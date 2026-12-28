import { create } from 'zustand'
import {
  syncLibrary,
  lastSyncedAt,
  syncedSongNames,
  removeSongFromDrive,
  backupSongToDrive,
  forceUploadSongToDrive,
  forcePullSongFromDrive,
  downloadSongToLibrary,
  renameSongOnDrive,
  canEvictSong,
  resetSyncState,
  ensureSyncAccount,
} from '../sync/sync'
import { useLibraryStore } from './useLibraryStore'
import { getFile } from '../db/db'
import { clearTombstone } from '../sync/tombstones'
import { errorMessage } from '../utils/errorMessage'

/**
 * Google Drive sync state: connection, last sync time, and scheduling.
 * Auto-sync is debounced and never blocks the UI; failures surface in the
 * Settings section (a background hiccup must not pop an error banner).
 */

interface SongSyncState {
  status: 'pending' | 'syncing' | 'synced' | 'error'
  error?: string
  updatedAt?: number
}

interface SyncStore {
  connected: boolean
  account?: string
  syncing: boolean
  lastSyncedAt?: number
  /** Songs backed up on Drive per the last synced manifest (badge in the sidebar). */
  syncedNames: Set<string>
  error?: string
  /** Number of local changes not yet synced. */
  pendingChanges: number
  /** Per-song sync status + last error. */
  songStatus: Record<string, SongSyncState>
  /** Songs that diverged on both sides and need user resolution. */
  conflicts: string[]
  /** Load connection state + last sync time; called once at startup after the library hydrates. */
  init: () => Promise<void>
  connect: () => Promise<void>
  disconnect: () => Promise<void>
  syncNow: (auto?: boolean) => Promise<void>
  /** Per-song: remove its Drive backup (local copy is kept) and stop backing it up. */
  removeBackup: (name: string) => Promise<void>
  /** Per-song: upload or reconcile just this song right now. */
  backupSong: (name: string) => Promise<void>
  /** Per-song: delete the local stems of a backed-up song (it re-downloads on open). */
  freeUpSpace: (name: string) => Promise<void>
  /** Per-song: download a remote-only song's stems, reporting progress 0..1. */
  downloadSong: (name: string, onProgress?: (percent: number) => void) => Promise<void>
  /** Download every remote-only song, reporting aggregated progress 0..1. */
  downloadAllSongs: (onProgress?: (name: string, percent: number) => void) => Promise<void>
  /** Evict the stems of every backed-up song except the N most recently opened. */
  freeUpOldest: (keep?: number) => Promise<number>
  /** Rename a remote-only song on Drive, then locally. */
  renameRemoteSong: (oldName: string, newName: string) => Promise<void>
  /** Clear the auto-sync toast notice. */
  clearNotice: () => void
  /** Debounced background sync after library changes or on startup. */
  scheduleSync: () => void
  /** Resolve a sync conflict for a song. */
  resolveConflict: (name: string, choice: 'local' | 'remote' | 'both') => Promise<void>
}

const AUTO_SYNC_DELAY_MS = 3000

let autoSyncTimer: ReturnType<typeof setTimeout> | undefined
/** Bumped on disconnect so in-flight sync completions cannot touch the reset store. */
let syncGeneration = 0

export const useSyncStore = create<SyncStore>((set, get) => ({
  connected: false,
  account: undefined,
  syncing: false,
  lastSyncedAt: undefined,
  syncedNames: new Set(),
  error: undefined,
  pendingChanges: 0,
  songStatus: {},
  conflicts: [],

  init: async () => {
    if (!window.api) return
    const status = await window.api.driveStatus().catch(() => undefined)
    if (!status?.connected) return
    await ensureSyncAccount(status.account).catch(() => false)
    set({ connected: true, ...(status.account ? { account: status.account } : {}) })
    set({ lastSyncedAt: await lastSyncedAt().catch(() => undefined) })
    // Songs backed up before this session still show their Drive badge.
    const synced = await syncedSongNames().catch(() => new Set<string>())
    set({ syncedNames: synced })
    const songStatusMap: Record<string, SongSyncState> = {}
    for (const record of useLibraryStore.getState().records.values()) {
      songStatusMap[record.name] = { status: synced.has(record.name) ? 'synced' : 'pending', updatedAt: Date.now() }
    }
    set({
      songStatus: songStatusMap,
      pendingChanges: [...useLibraryStore.getState().records.values()].filter((r) => !synced.has(r.name)).length,
    })
    get().scheduleSync()
  },

  connect: async () => {
    if (!window.api) return
    set({ error: undefined })
    try {
      const status = await window.api.driveConnect()
      const accountChanged = await ensureSyncAccount(status.account)
      if (accountChanged) {
        set({
          lastSyncedAt: undefined,
          syncedNames: new Set(),
          pendingChanges: 0,
          songStatus: {},
          conflicts: [],
        })
      }
      set({ connected: true, ...(status.account ? { account: status.account } : {}) })
      // A fresh connection syncs immediately.
      await get().syncNow()
    } catch (reason) {
      // A cancelled sign-in popup is a normal outcome, not an error.
      if (reason instanceof Error && /cancel/i.test(reason.message)) return
      set({ error: errorMessage(reason, String(reason)) })
    }
  },

  disconnect: async () => {
    if (!window.api) return
    if (autoSyncTimer) {
      clearTimeout(autoSyncTimer)
      autoSyncTimer = undefined
    }
    await window.api.driveDisconnect()
    syncGeneration += 1
    await resetSyncState()
    set({
      connected: false,
      account: undefined,
      syncing: false,
      lastSyncedAt: undefined,
      syncedNames: new Set(),
      pendingChanges: 0,
      songStatus: {},
      conflicts: [],
      error: undefined,
    })
  },

  syncNow: async (_auto) => {
    if (get().syncing || !get().connected) return
    const generation = syncGeneration
    set({ syncing: true, error: undefined })
    try {
      const result = await syncLibrary()
      if (generation !== syncGeneration) return
      const status = { ...get().songStatus }
      for (const name of result.syncedNames) status[name] = { status: 'synced', updatedAt: Date.now() }
      for (const name of result.conflicts)
        status[name] = { status: 'pending', error: 'Conflict', updatedAt: Date.now() }
      set({
        lastSyncedAt: Date.now(),
        syncedNames: result.syncedNames,
        conflicts: result.conflicts,
        pendingChanges: result.conflicts.length,
        songStatus: status,
      })
    } catch (reason) {
      if (generation !== syncGeneration) return
      set({ error: errorMessage(reason, String(reason)) })
    } finally {
      if (generation === syncGeneration) set({ syncing: false })
    }
  },

  removeBackup: async (name) => {
    if (get().syncing || !get().connected) return
    await runSync(set, get, () => removeSongFromDrive(name))
  },

  backupSong: async (name) => {
    if (get().syncing || !get().connected) return
    await runSync(set, get, () => backupSongToDrive(name))
  },

  freeUpSpace: async (name) => {
    // Eviction works offline: the snapshot guarantees the Drive copy exists.
    if (get().syncing) return
    set({ syncing: true })
    try {
      if (!(await canEvictSong(name))) return
      await useLibraryStore.getState().evictSong(name)
    } finally {
      set({ syncing: false })
    }
  },

  downloadSong: async (name, onProgress) => {
    if (!get().connected) throw new Error('Google Drive is not connected.')
    if (get().syncing) throw new Error('A Google Drive sync is already in progress.')
    set({ syncing: true })
    try {
      await downloadSongToLibrary(name, onProgress)
    } finally {
      set({ syncing: false })
    }
  },

  downloadAllSongs: async (onProgress) => {
    if (!get().connected) throw new Error('Google Drive is not connected.')
    if (get().syncing) throw new Error('A Google Drive sync is already in progress.')
    set({ syncing: true })
    try {
      const records = [...useLibraryStore.getState().records.values()].filter((record) => record.remoteOnly)
      const total = records.length
      let done = 0
      for (const record of records) {
        await downloadSongToLibrary(record.name, (percent) =>
          onProgress?.(record.name, total ? (done + percent) / total : 1),
        )
        done += 1
        onProgress?.(record.name, total ? done / total : 1)
      }
    } finally {
      set({ syncing: false })
    }
  },

  freeUpOldest: async (keep = 5) => {
    if (get().syncing) return 0
    set({ syncing: true })
    try {
      const records = [...useLibraryStore.getState().records.values()]
        .filter((record) => !record.remoteOnly)
        .sort((a, b) => b.lastOpened - a.lastOpened)
      const candidates = records.slice(keep)
      let freed = 0
      for (const record of candidates) {
        if (!(await canEvictSong(record.name))) continue
        for (const fileId of Object.values(record.stems)) {
          if (!fileId) continue
          const file = await getFile(fileId)
          if (file) freed += file.size
        }
        await useLibraryStore.getState().evictSong(record.name)
      }
      return freed
    } finally {
      set({ syncing: false })
    }
  },

  renameRemoteSong: async (oldName, newName) => {
    if (get().syncing) throw new Error('A Google Drive sync is already in progress.')
    set({ syncing: true, error: undefined })
    try {
      const synced = await renameSongOnDrive(oldName, newName)
      await useLibraryStore.getState().renameSongName(oldName, newName)
      set({ syncedNames: synced })
    } finally {
      set({ syncing: false })
    }
  },

  resolveConflict: async (name, choice) => {
    if (get().syncing || !get().connected) {
      set({ error: 'Cannot resolve conflict while Drive is offline or syncing.' })
      return
    }
    const library = useLibraryStore.getState()
    set({ syncing: true, error: undefined })
    try {
      if (choice === 'local') {
        const synced = await forceUploadSongToDrive(name)
        set({ syncedNames: synced, conflicts: get().conflicts.filter((item) => item !== name) })
      } else if (choice === 'remote') {
        const synced = await forcePullSongFromDrive(name)
        set({ syncedNames: synced, conflicts: get().conflicts.filter((item) => item !== name) })
      } else {
        const newName = library.uniqueName(`${name}-local`)
        await library.renameSongName(name, newName)
        await clearTombstone(name)
        await forcePullSongFromDrive(name)
        const synced = await backupSongToDrive(newName)
        set({ syncedNames: synced, conflicts: get().conflicts.filter((item) => item !== name) })
      }
      set({ pendingChanges: get().conflicts.length, lastSyncedAt: Date.now() })
    } catch (reason) {
      set({ error: errorMessage(reason, String(reason)) })
    } finally {
      set({ syncing: false })
    }
  },

  scheduleSync: () => {
    if (!get().connected || get().syncing || autoSyncTimer) return
    const synced = get().syncedNames
    const pending = [...useLibraryStore.getState().records.values()].filter((record) => !synced.has(record.name)).length
    set({ pendingChanges: pending })
    const status = { ...get().songStatus }
    for (const record of useLibraryStore.getState().records.values()) {
      if (!status[record.name])
        status[record.name] = { status: synced.has(record.name) ? 'synced' : 'pending', updatedAt: Date.now() }
    }
    set({ songStatus: status })
    autoSyncTimer = setTimeout(() => {
      autoSyncTimer = undefined
      void get().syncNow(true)
    }, AUTO_SYNC_DELAY_MS)
  },

  clearNotice: () => {
    set({ error: undefined })
  },
}))

/** Shared body of every explicit sync action: mutex, last-synced stamp, error line. */
async function runSync(
  set: (partial: Partial<SyncStore>) => void,
  get: () => SyncStore,
  action: () => Promise<Set<string>>,
  _auto = false,
): Promise<void> {
  const generation = syncGeneration
  set({ syncing: true, error: undefined })
  try {
    const syncedNames = await action()
    if (generation !== syncGeneration) return
    set({ lastSyncedAt: Date.now(), syncedNames })
  } catch (reason) {
    if (generation !== syncGeneration) return
    set({ error: errorMessage(reason, String(reason)) })
  } finally {
    if (generation === syncGeneration) set({ syncing: false })
  }
}
