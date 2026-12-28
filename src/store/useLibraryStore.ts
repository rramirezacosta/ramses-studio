import { create } from 'zustand'
import { deleteSongWithFiles, getFile, isQuotaError, listSongs, putSong, putSongWithFiles, renameSong } from '../db/db'
import { newRecordId, type FileRecord, type RecordId, type SongPayload, type SongRecord } from '../db/types'
import { clearTombstone, recordTombstone } from '../sync/tombstones'
import type { Song } from '../types/audio'
import { errorMessage } from '../utils/errorMessage'

/**
 * The song library, persisted in IndexedDB. The store keeps the raw records
 * plus blob object URLs for covers, and exposes the UI-facing `Song` shape
 * the sidebar consumes.
 */

/** Leading articles are ignored when alphabetizing, so "The Beatles" files under B and "Los Fabulosos Cadillacs" under F. */
const LEADING_ARTICLE = /^(the|los|las|les)-/i

const songSortKey = (name: string) => name.replace(LEADING_ARTICLE, '')

const compareSongs = (a: Song, b: Song) =>
  songSortKey(a.name).localeCompare(songSortKey(b.name)) || a.name.localeCompare(b.name)

interface LibraryStore {
  /** UI-facing songs (alphabetical), each with a cover object URL when available. */
  songs: Song[]
  loading: boolean
  /** Set when IndexedDB itself failed (private mode, corrupted database...). */
  unavailable: string | undefined
  /** Internal record lookup by slug name. */
  records: Map<string, SongRecord>
  /** Cover object URLs by slug name; revoked on delete. */
  covers: Map<string, string>
  hydrate: () => Promise<void>
  hasName: (name: string) => boolean
  /** First free "name", "name-1", "name-2"... slug for keep-both imports. */
  uniqueName: (base: string) => string
  persistSeparation: (name: string, stems: Record<string, Uint8Array>, cover: Uint8Array | null) => Promise<Song>
  getStemBuffer: (name: string, stemName: string) => Promise<ArrayBuffer>
  touchSong: (name: string, patch: { duration?: number }) => Promise<void>
  renameSongName: (oldName: string, newName: string) => Promise<void>
  deleteSong: (name: string) => Promise<void>
  /** Delete without recording a sync tombstone (used when the remote already deleted it). */
  deleteSongLocal: (name: string) => Promise<void>
  /** Store a song pulled from Drive, replacing any local copy of the same slug. */
  upsertRemoteSong: (
    payload: SongPayload,
    files: Array<{ stemName: string; bytes: Uint8Array }>,
    cover?: Uint8Array,
  ) => Promise<Song>
  /**
   * Restore evicted stems (and optionally the cover) of a remote-only song
   * with freshly downloaded bytes, flipping it back to fully local.
   */
  applyStemFiles: (
    name: string,
    files: Array<{ stemName: string; bytes: Uint8Array }>,
    cover?: Uint8Array,
  ) => Promise<Song>
  /** Delete the local stem blobs of a backed-up song, keeping metadata + cover. */
  evictSong: (name: string) => Promise<void>
  /** Swap an updated record into the in-memory maps (used by the sync engine). */
  replaceRecord: (next: SongRecord) => void
  deleteStem: (name: string, stemName: string) => Promise<void>
}

const toUiSong = (record: SongRecord, covers: Map<string, string>): Song => ({
  name: record.name,
  stems: Object.keys(record.stems).sort(),
  ...(record.remoteOnly ? { remoteOnly: true } : {}),
  ...(covers.has(record.name) ? { cover: covers.get(record.name) } : {}),
  lastOpened: record.lastOpened,
  duration: record.duration,
  size: record.size,
})

const buildUiSongs = (records: Map<string, SongRecord>, covers: Map<string, string>): Song[] =>
  [...records.values()].map((record) => toUiSong(record, covers)).sort(compareSongs)

/** Thrown when IndexedDB refuses a write because the storage quota is exhausted. */
export class LibraryQuotaError extends Error {
  constructor() {
    super('Storage quota exceeded.')
    this.name = 'LibraryQuotaError'
  }
}

/** Build a FileRecord from raw bytes without writing yet. */
function buildFileRecord(recordId: RecordId, name: string, mime: string, bytes: Uint8Array): FileRecord {
  const blob = new Blob([bytes as Uint8Array<ArrayBuffer>], { type: mime })
  return { id: recordId, name, mime, size: blob.size, createdAt: Date.now(), blob }
}

/**
 * Write song metadata and media file changes in a single atomic transaction,
 * translating browser storage quota errors into LibraryQuotaError.
 */
async function putSongWithFilesOrQuota(
  song: SongRecord,
  filesToPut: FileRecord[],
  fileIdsToDelete: RecordId[] = [],
): Promise<void> {
  try {
    await putSongWithFiles(song, filesToPut, fileIdsToDelete)
  } catch (reason) {
    if (isQuotaError(reason)) throw new LibraryQuotaError()
    throw reason
  }
}

function hasAllLocalStems(stems: Record<string, RecordId | null>): boolean {
  const values = Object.values(stems)
  return values.length > 0 && values.every((fileId) => fileId !== null)
}

/** A media file to store together with its song record. */
interface PendingFile {
  name: string
  mime: string
  bytes: Uint8Array
  stemName?: string
  isCover?: boolean
}

/**
 * Write every file then the song record; rolls back already-written blobs if
 * anything fails, so a crash or quota error never leaves a half-imported song.
 */
async function computeRecordSize(record: SongRecord): Promise<number> {
  let total = 0
  for (const fileId of Object.values(record.stems)) {
    if (!fileId) continue
    const file = await getFile(fileId)
    if (file) total += file.size
  }
  if (record.coverFileId) {
    const file = await getFile(record.coverFileId)
    if (file) total += file.size
  }
  return total
}

async function writeSongWithFiles(record: SongRecord, files: PendingFile[]): Promise<Song> {
  const fileRecords: FileRecord[] = []
  const stemFileIds: Record<string, RecordId> = {}
  let coverFileId: RecordId | undefined
  let coverBytes: Uint8Array | undefined
  for (const file of files) {
    const fileId = newRecordId()
    fileRecords.push(buildFileRecord(fileId, file.name, file.mime, file.bytes))
    if (file.isCover) {
      coverFileId = fileId
      coverBytes = file.bytes
    } else if (file.stemName) {
      stemFileIds[file.stemName] = fileId
    }
  }
  const existing = useLibraryStore.getState().records.get(record.name)
  const obsoleteFileIds = existing
    ? [
        ...Object.values(existing.stems).filter((fileId): fileId is RecordId => fileId !== null),
        ...(existing.coverFileId ? [existing.coverFileId] : []),
      ]
    : []
  const mergedStems = { ...record.stems, ...stemFileIds }
  const full: SongRecord = {
    ...record,
    // Seed stems (null ids for a remote-only pull) survive for files not provided.
    stems: mergedStems,
    ...(coverFileId ? { coverFileId } : {}),
    remoteOnly: !hasAllLocalStems(mergedStems),
    size: files.reduce((sum, file) => sum + file.bytes.length, 0),
  }
  // Commit blobs, obsolete-blob cleanup, and song metadata atomically.
  await putSongWithFilesOrQuota(full, fileRecords, obsoleteFileIds)
  const { records, covers } = useLibraryStore.getState()
  records.set(full.name, full)
  const previousCover = covers.get(full.name)
  if (coverFileId && coverBytes) {
    if (previousCover) URL.revokeObjectURL(previousCover)
    covers.set(
      full.name,
      URL.createObjectURL(new Blob([coverBytes as Uint8Array<ArrayBuffer>], { type: 'image/jpeg' })),
    )
  } else if (previousCover && !coverFileId) {
    URL.revokeObjectURL(previousCover)
    covers.delete(full.name)
  }
  useLibraryStore.setState({ songs: buildUiSongs(records, covers) })
  return toUiSong(full, covers)
}

/** Remove a song from the in-memory maps and refresh the UI list. */
async function forgetSong(name: string): Promise<void> {
  const { records, covers } = useLibraryStore.getState()
  records.delete(name)
  const cover = covers.get(name)
  if (cover) {
    URL.revokeObjectURL(cover)
    covers.delete(name)
  }
  useLibraryStore.setState({ songs: buildUiSongs(records, covers) })
}

/** Read the current library snapshot without subscribing a component to the store. */
export function getSongByName(name: string): Song | undefined {
  return useLibraryStore.getState().songs.find((song) => song.name === name)
}

export const useLibraryStore = create<LibraryStore>((set, get) => ({
  songs: [],
  loading: true,
  unavailable: undefined,
  records: new Map(),
  covers: new Map(),

  hydrate: async () => {
    try {
      const covers = get().covers
      const stored = await listSongs()
      const records = new Map<string, SongRecord>()
      for (const record of stored) {
        let next = record
        if (record.size === undefined) {
          const size = await computeRecordSize(record)
          next = { ...record, size }
          await putSong(next)
        }
        records.set(next.name, next)
      }
      // Recreate cover object URLs for the session; blobs stay in IndexedDB.
      await Promise.all(
        [...records.values()].map(async (record) => {
          if (!record.coverFileId || covers.has(record.name)) return
          const file = await getFile(record.coverFileId)
          if (file) covers.set(record.name, URL.createObjectURL(file.blob))
        }),
      )
      set({
        records,
        songs: buildUiSongs(records, covers),
        loading: false,
        unavailable: undefined,
      })
    } catch (reason) {
      set({
        loading: false,
        unavailable: errorMessage(reason, String(reason)),
      })
    }
  },

  hasName: (name) => get().records.has(name),

  uniqueName: (base) => {
    // Suffix 0 probes the base name; the first duplicate becomes name-1 (not name-2).
    const { records } = get()
    for (let suffix = 0; ; suffix += 1) {
      const candidate = suffix === 0 ? base : `${base}-${suffix}`
      if (!records.has(candidate)) return candidate
    }
  },

  persistSeparation: async (name, stems, cover) => {
    const files: PendingFile[] = Object.entries(stems).map(([stemName, bytes]) => ({
      name: `${stemName}.mp3`,
      mime: 'audio/mpeg',
      bytes,
      stemName,
    }))
    if (cover?.length) files.push({ name: 'cover.jpg', mime: 'image/jpeg', bytes: cover, isCover: true })
    const now = Date.now()
    const song = await writeSongWithFiles({ name, createdAt: now, lastOpened: now, duration: 0, stems: {} }, files)
    // A fresh import re-creates the slug: any pending deletion tombstone is void.
    await clearTombstone(name)
    return song
  },

  getStemBuffer: async (name, stemName) => {
    const record = get().records.get(name)
    const fileId = record?.stems[stemName]
    if (!fileId) throw new Error(`Missing stem "${stemName}" for "${name}".`)
    const file = await getFile(fileId)
    if (!file) throw new Error(`Missing stem data for "${stemName}".`)
    return file.blob.arrayBuffer()
  },
  touchSong: async (name, patch) => {
    const record = get().records.get(name)
    if (!record) return
    const next = { ...record, ...patch, lastOpened: Date.now() }
    await putSong(next)
    get().records.set(name, next)
    set({ songs: buildUiSongs(get().records, get().covers) })
  },

  renameSongName: async (oldName, newName) => {
    const { records, covers } = get()
    const record = records.get(oldName)
    if (!record || oldName === newName) return
    // Renaming back onto a deleted slug re-creates it; persist the fresh
    // createdAt so the sync tombstone rule (createdAt > deletedAt) survives restarts.
    const clearedTombstone = await clearTombstone(newName)
    const createdAt = clearedTombstone ? Date.now() : record.createdAt
    await renameSong(oldName, newName, createdAt)
    await recordTombstone(oldName)
    records.delete(oldName)
    records.set(newName, { ...record, name: newName, createdAt })
    const cover = covers.get(oldName)
    if (cover) {
      covers.delete(oldName)
      covers.set(newName, cover)
    }
    set({ songs: buildUiSongs(records, covers) })
  },

  deleteSong: async (name) => {
    await deleteSongWithFiles(name)
    await recordTombstone(name)
    await forgetSong(name)
  },

  deleteSongLocal: async (name) => {
    await deleteSongWithFiles(name)
    await forgetSong(name)
  },

  upsertRemoteSong: async (payload, files, cover) => {
    const pending: PendingFile[] = files.map(({ stemName, bytes }) => ({
      name: `${stemName}.mp3`,
      mime: 'audio/mpeg',
      bytes,
      stemName,
    }))
    if (cover) pending.push({ name: 'cover.jpg', mime: 'image/jpeg', bytes: cover, isCover: true })
    // Stem names are seeded as null ids: without downloaded bytes the song is
    // remote-only and its stems re-download from Drive on demand.
    return writeSongWithFiles(
      {
        name: payload.name,
        createdAt: payload.createdAt,
        lastOpened: payload.lastOpened,
        duration: payload.duration,
        stems: Object.fromEntries(payload.stems.map((stemName) => [stemName, null])),
      },
      pending,
    )
  },

  applyStemFiles: async (name, files, cover) => {
    const record = get().records.get(name)
    if (!record) throw new Error(`"${name}" is not in the local library.`)
    const fileRecords: FileRecord[] = []
    const obsoleteFileIds: RecordId[] = []
    const stems = { ...record.stems }
    for (const { stemName, bytes } of files) {
      const previousStemId = stems[stemName]
      if (previousStemId) obsoleteFileIds.push(previousStemId)
      const fileId = newRecordId()
      fileRecords.push(buildFileRecord(fileId, `${stemName}.mp3`, 'audio/mpeg', bytes))
      stems[stemName] = fileId
    }
    let coverFileId = record.coverFileId
    if (cover?.length) {
      if (record.coverFileId) obsoleteFileIds.push(record.coverFileId)
      coverFileId = newRecordId()
      fileRecords.push(buildFileRecord(coverFileId, 'cover.jpg', 'image/jpeg', cover))
    }
    const next: SongRecord = {
      ...record,
      stems,
      ...(coverFileId ? { coverFileId } : {}),
      // Only flip remoteOnly to false once every stem has a local blob; a
      // cover-only refresh on a remote-only song must keep remoteOnly: true.
      remoteOnly: !hasAllLocalStems(stems),
    }
    const addedSize = fileRecords.reduce((sum, file) => sum + file.size, 0)
    let retainedSize = 0
    const newIds = new Set(fileRecords.map((file) => file.id))
    for (const fileId of Object.values(stems)) {
      if (!fileId || newIds.has(fileId)) continue
      const existing = await getFile(fileId)
      if (existing) retainedSize += existing.size
    }
    if (coverFileId && !newIds.has(coverFileId)) {
      const existing = await getFile(coverFileId)
      if (existing) retainedSize += existing.size
    }
    next.size = retainedSize + addedSize
    // Atomically persist new blobs, remove replaced blobs, and update the song.
    await putSongWithFilesOrQuota(next, fileRecords, obsoleteFileIds)
    if (cover?.length) {
      const { covers } = get()
      const previous = covers.get(name)
      if (previous) URL.revokeObjectURL(previous)
      covers.set(name, URL.createObjectURL(new Blob([cover as Uint8Array<ArrayBuffer>], { type: 'image/jpeg' })))
    }
    get().records.set(name, next)
    set({ songs: buildUiSongs(get().records, get().covers) })
    return toUiSong(next, get().covers)
  },

  evictSong: async (name) => {
    const record = get().records.get(name)
    if (!record || record.remoteOnly) return
    // Covers (a few KB) stay local so the sidebar keeps showing artwork.
    const stemIds = Object.values(record.stems).filter((fileId): fileId is RecordId => fileId !== null)
    if (!stemIds.length) return
    const coverSize = record.coverFileId ? ((await getFile(record.coverFileId))?.size ?? 0) : 0
    const next: SongRecord = {
      ...record,
      stems: Object.fromEntries(Object.keys(record.stems).map((stemName) => [stemName, null])),
      remoteOnly: true,
      size: coverSize,
    }
    await putSongWithFilesOrQuota(next, [], stemIds)
    get().records.set(name, next)
    set({ songs: buildUiSongs(get().records, get().covers) })
  },

  replaceRecord: (next) => {
    const { records } = get()
    records.set(next.name, next)
    set({ songs: buildUiSongs(records, get().covers) })
  },

  deleteStem: async (name, stemName) => {
    const record = get().records.get(name)
    const fileId = record?.stems[stemName]
    if (!record || !fileId) return
    const remaining = Object.keys(record.stems).filter((key) => key !== stemName)
    // Covers alone do not keep a song alive, matching the previous on-disk behavior.
    if (!remaining.length) {
      await deleteSongWithFiles(name)
      await recordTombstone(name)
      await forgetSong(name)
      return
    }
    const stems = { ...record.stems }
    delete stems[stemName]
    const nextRecord: SongRecord = { ...record, stems }
    nextRecord.size = await computeRecordSize(nextRecord)
    await putSongWithFilesOrQuota(nextRecord, [], [fileId])
    get().records.set(name, nextRecord)
    set({ songs: buildUiSongs(get().records, get().covers) })
  },
}))
