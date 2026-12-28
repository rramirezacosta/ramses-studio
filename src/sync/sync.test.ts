import { beforeEach, describe, expect, it, vi } from 'vitest'
import { getKv, openLibrary, setKv } from '../db/db'
import type { FileRecord, SongRecord } from '../db/types'
import { useLibraryStore } from '../store/useLibraryStore'
import { useSyncStore } from '../store/useSyncStore'
import { ensureSyncAccount, resetSyncState, syncLibrary, type Manifest, type ManifestFile } from './sync'
import { getPendingTombstones, recordTombstone } from './tombstones'

const mockDb = vi.hoisted(() => ({ files: new Map<string, FileRecord>() }))

vi.mock('../db/db', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../db/db')>()
  return {
    ...actual,
    getFile: async (id: string) => mockDb.files.get(id),
  }
})

const encode = (value: unknown): Uint8Array => new TextEncoder().encode(JSON.stringify(value))

async function sha256(bytes: Uint8Array): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', bytes as Uint8Array<ArrayBuffer>)
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, '0')).join('')
}

async function clearDb(): Promise<void> {
  const db = await openLibrary()
  const transaction = db.transaction(['files', 'songs', 'kv'], 'readwrite')
  await Promise.all([
    transaction.objectStore('files').clear(),
    transaction.objectStore('songs').clear(),
    transaction.objectStore('kv').clear(),
  ])
  await transaction.done
}

describe('Drive sync state', () => {
  beforeEach(async () => {
    await clearDb()
    mockDb.files.clear()
    await resetSyncState()
    useLibraryStore.setState({ records: new Map(), songs: [], covers: new Map() })
    vi.restoreAllMocks()
  })

  it('keeps the previous snapshot for conflicted songs so the next sync does not overwrite Drive', async () => {
    const slug = 'artist--song'
    const createdAt = 10
    const baseStem = encode('base stem')
    const localStem = encode('local stem')
    const remoteStem = encode('remote stem')
    const baseJson = encode({ name: slug, createdAt, lastOpened: 0, duration: 90, stems: ['vocals'] })
    const remoteJson = encode({ name: slug, createdAt, lastOpened: 0, duration: 120, stems: ['vocals'] })

    const fileMeta = async (fileId: string, bytes: Uint8Array): Promise<ManifestFile> => ({
      fileId,
      sha256: await sha256(bytes),
      size: bytes.length,
    })
    const remoteEntry = {
      name: slug,
      json: await fileMeta('remote-json', remoteJson),
      stems: { vocals: await fileMeta('remote-stem', remoteStem) },
    }
    const snapshotEntry = {
      name: slug,
      json: await fileMeta('base-json', baseJson),
      stems: { vocals: await fileMeta('base-stem', baseStem) },
    }
    const remoteManifest: Manifest = { version: 1, songs: { [slug]: remoteEntry }, tombstones: {} }
    const snapshotManifest: Manifest = { version: 1, songs: { [slug]: snapshotEntry }, tombstones: {} }

    const localFile = {
      id: 'local-stem',
      name: 'vocals.mp3',
      mime: 'audio/mpeg',
      size: localStem.length,
      createdAt,
      blob: { arrayBuffer: async () => localStem.buffer },
    } as unknown as FileRecord
    mockDb.files.set(localFile.id, localFile)
    const record: SongRecord = {
      name: slug,
      createdAt,
      lastOpened: 1,
      duration: 100,
      stems: { vocals: localFile.id },
    }
    await setKv('drive-sync-manifest', snapshotManifest)
    useLibraryStore.setState({
      records: new Map([[slug, record]]),
      songs: [{ name: slug, stems: ['vocals'], duration: 100, lastOpened: 1 }],
      covers: new Map(),
    })

    const uploads: Array<{ name: string; bytes: Uint8Array }> = []
    const api = {
      driveStatus: vi.fn().mockResolvedValue({ connected: true, account: 'user@example.com' }),
      driveList: vi.fn().mockResolvedValue([{ id: 'manifest-1', name: 'manifest.json', mimeType: 'application/json' }]),
      driveDownload: vi.fn().mockImplementation(async (fileId: string) => {
        if (fileId === 'manifest-1') return encode(remoteManifest)
        throw new Error(`Unexpected download ${fileId}`)
      }),
      driveUpload: vi.fn().mockImplementation(async (request: { name: string; bytes: Uint8Array }) => {
        uploads.push({ name: request.name, bytes: request.bytes })
        return { id: 'manifest-1' }
      }),
      driveDelete: vi.fn().mockResolvedValue(undefined),
    }
    Object.defineProperty(window, 'api', { value: api, configurable: true })

    const first = await syncLibrary()
    expect(first.conflicts).toEqual([slug])
    expect(uploads.map((upload) => upload.name)).toEqual(['manifest.json'])

    const afterFirst = await getKv<Manifest>('drive-sync-manifest')
    expect(afterFirst?.songs[slug]?.stems.vocals?.sha256).toBe(snapshotEntry.stems.vocals.sha256)
    expect(afterFirst?.songs[slug]?.json.sha256).toBe(snapshotEntry.json.sha256)

    const second = await syncLibrary()
    expect(second.conflicts).toEqual([slug])
    expect(uploads.map((upload) => upload.name)).toEqual(['manifest.json', 'manifest.json'])
    const uploaded = JSON.parse(new TextDecoder().decode(uploads[1]!.bytes)) as Manifest
    expect(uploaded.songs[slug]?.stems.vocals?.sha256).toBe(remoteEntry.stems.vocals.sha256)
  })

  it('clears account-scoped sync state when the connected account changes', async () => {
    expect(await ensureSyncAccount('old@example.com')).toBe(false)
    await setKv('drive-sync-manifest', { version: 1, songs: {}, tombstones: {} })
    await setKv('drive-sync-manifest-file-id', 'manifest-1')
    await setKv('drive-sync-hashes', { 'file:1': 'abc' })
    await setKv('drive-last-synced', 123)
    await setKv('drive-sync-excluded', ['song--one'])
    await recordTombstone('song--two')

    expect(await ensureSyncAccount('new@example.com')).toBe(true)

    expect(await getKv('drive-sync-manifest')).toBeUndefined()
    expect(await getKv('drive-sync-manifest-file-id')).toBeUndefined()
    expect(await getKv('drive-sync-hashes')).toBeUndefined()
    expect(await getKv('drive-last-synced')).toBeUndefined()
    expect(await getKv('drive-sync-excluded')).toBeUndefined()
    expect(await getPendingTombstones()).toEqual({})
  })

  it('clears persisted sync state when disconnecting Drive', async () => {
    const api = { driveDisconnect: vi.fn().mockResolvedValue(undefined) }
    Object.defineProperty(window, 'api', { value: api, configurable: true })
    await setKv('drive-sync-manifest', { version: 1, songs: {}, tombstones: {} })
    await setKv('drive-sync-manifest-file-id', 'manifest-1')
    await setKv('drive-sync-hashes', { 'file:1': 'abc' })
    await setKv('drive-last-synced', 123)
    await setKv('drive-sync-excluded', ['song--one'])
    await recordTombstone('song--two')
    useSyncStore.setState({
      connected: true,
      account: 'user@example.com',
      syncing: true,
      syncedNames: new Set(['song--one']),
      pendingChanges: 1,
    })

    await useSyncStore.getState().disconnect()

    expect(api.driveDisconnect).toHaveBeenCalledTimes(1)
    expect(await getKv('drive-sync-manifest')).toBeUndefined()
    expect(await getKv('drive-sync-manifest-file-id')).toBeUndefined()
    expect(await getKv('drive-sync-hashes')).toBeUndefined()
    expect(await getKv('drive-last-synced')).toBeUndefined()
    expect(await getKv('drive-sync-excluded')).toBeUndefined()
    expect(await getPendingTombstones()).toEqual({})
    const state = useSyncStore.getState()
    expect(state.connected).toBe(false)
    expect(state.syncing).toBe(false)
    expect(state.syncedNames.size).toBe(0)
    expect(state.pendingChanges).toBe(0)
  })
})
