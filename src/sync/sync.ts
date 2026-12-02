import { getFile, getKv, setKv, updateSong } from '../db/db'
import type { RecordId, SongPayload, SongRecord } from '../db/types'
import { useLibraryStore } from '../store/useLibraryStore'
import { clearAllTombstones, getPendingTombstones } from './tombstones'

/**
 * Two-way sync between the local IndexedDB library and the Google Drive
 * app-data folder. The manifest carries per-file SHA-256 checksums and
 * deletion tombstones; the last synced manifest is the snapshot both sides
 * are diffed against.
 *
 * File conflict rules: a side that matches the snapshot is unchanged; when
 * both sides changed, the local device wins (local-first app). Stems are
 * immutable, so real conflicts are renames, deletions and song metadata.
 */

const MANIFEST_NAME = 'manifest.json'
const MANIFEST_VERSION = 1

const MANIFEST_SNAPSHOT_KEY = 'drive-sync-manifest'
const MANIFEST_FILE_ID_KEY = 'drive-sync-manifest-file-id'
const HASH_CACHE_KEY = 'drive-sync-hashes'
const LAST_SYNCED_KEY = 'drive-last-synced'
/** Per-device slugs the user excluded from Drive backup ("Remove from Google Drive"). */
const EXCLUDED_KEY = 'drive-sync-excluded'

/** Drive file entry inside the manifest. */
export interface ManifestFile {
  fileId: string
  sha256: string
  size: number
  modifiedTime?: string
}

export interface ManifestSong {
  name: string
  json: ManifestFile
  stems: Record<string, ManifestFile>
  cover?: ManifestFile
}

export interface Manifest {
  version: number
  songs: Record<string, ManifestSong>
  /** Slug → deletion time (epoch ms). Tombstones are kept forever. */
  tombstones: Record<string, number>
}

const EMPTY_MANIFEST: Manifest = { version: MANIFEST_VERSION, songs: {}, tombstones: {} }

const songJsonName = (slug: string) => `song/${slug}.json`
const stemFileName = (slug: string, stemName: string) => `stems/${slug}/${stemName}.mp3`
const coverFileName = (slug: string) => `covers/${slug}.jpg`

const snapshotKey = (fileId: string, size: number) => `${fileId}:${size}`

const hashCache = async (): Promise<Record<string, string>> =>
  (await getKv<Record<string, string>>(HASH_CACHE_KEY)) ?? {}

async function sha256Hex(bytes: Uint8Array, cacheKey?: string): Promise<string> {
  const cache = cacheKey ? await hashCache() : undefined
  const cached = cacheKey ? cache?.[cacheKey] : undefined
  if (cached) return cached
  const digest = await crypto.subtle.digest('SHA-256', bytes as Uint8Array<ArrayBuffer>)
  const hex = [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, '0')).join('')
  if (cache && cacheKey) {
    cache[cacheKey] = hex
    await setKv(HASH_CACHE_KEY, cache)
  }
  return hex
}

function parseManifest(bytes: Uint8Array): Manifest {
  const manifest = JSON.parse(new TextDecoder().decode(bytes)) as Manifest
  if (typeof manifest !== 'object' || manifest === null || typeof manifest.version !== 'number') {
    throw new Error('The Drive library manifest is corrupted.')
  }
  return { version: manifest.version, songs: manifest.songs ?? {}, tombstones: manifest.tombstones ?? {} }
}

const encodeJson = (value: unknown): Uint8Array => new TextEncoder().encode(JSON.stringify(value))

async function uploadFile(
  name: string,
  mimeType: string,
  bytes: Uint8Array,
  sha256: string,
  fileId?: string,
): Promise<ManifestFile> {
  const uploaded = await window.api.driveUpload({ name, mimeType, bytes, ...(fileId ? { fileId } : {}) })
  return {
    fileId: uploaded.id,
    sha256,
    size: bytes.length,
    ...(uploaded.modifiedTime ? { modifiedTime: uploaded.modifiedTime } : {}),
  }
}

interface LocalFile {
  fileId: RecordId
  bytes: Uint8Array
  mime: string
  size: number
}

async function getLocalFile(fileId: RecordId): Promise<LocalFile | undefined> {
  const file = await getFile(fileId)
  if (!file) return undefined
  return { fileId, bytes: new Uint8Array(await file.blob.arrayBuffer()), mime: file.mime, size: file.size }
}

/** Metadata of a record as exchanged with Drive. */
function songPayload(record: SongRecord): SongPayload {
  return {
    name: record.name,
    createdAt: record.createdAt,
    lastOpened: record.lastOpened,
    duration: record.duration,
    stems: Object.keys(record.stems).sort(),
  }
}

/**
 * Reconcile one file against its remote and snapshot entries.
 * A side that matches the snapshot is unchanged; when both changed, the
 * local device wins. Returns the final manifest entry, optionally with
 * `repull` when the remote changed and the local side did not (the caller
 * re-downloads the whole song from the remote, which is authoritative).
 */
async function reconcileFile(options: {
  name: string
  local: LocalFile | undefined
  remote: ManifestFile | undefined
  snapshot: ManifestFile | undefined
  localSha?: string
}): Promise<{ file: ManifestFile; repull?: boolean; conflict?: boolean }> {
  const { name, local, remote, snapshot, localSha } = options
  if (!local) {
    // No local data: the remote is the only source of truth → re-pull.
    if (!remote) throw new Error(`Missing file "${name}".`)
    return { file: remote, repull: true }
  }
  if (!remote) {
    const sha = localSha ?? (await sha256Hex(local.bytes))
    return { file: await uploadFile(name, local.mime, local.bytes, sha) }
  }
  const sha = localSha ?? (await sha256Hex(local.bytes, snapshotKey(local.fileId, local.size)))
  if (remote.sha256 === sha) return { file: remote }
  // Locally unchanged since the snapshot: the remote changed → re-pull.
  if (snapshot?.sha256 === sha) return { file: remote, repull: true }
  // Both sides diverged since the snapshot: surface a conflict instead of silently overwriting.
  if (snapshot?.sha256 && snapshot.sha256 !== remote.sha256 && snapshot.sha256 !== sha && remote.sha256 !== sha) {
    return { file: remote, conflict: true }
  }
  // Local changed (first sync or remote-also-changed): the local side wins.
  return { file: await uploadFile(name, local.mime, local.bytes, sha, remote.fileId) }
}

/**
 * Pull one song's metadata (and cover) from Drive. With `withStems` the stem
 * blobs come along too (full local copy); without them the song lands as
 * remote-only and its stems download on demand when the user opens it.
 */
async function pullSong(slug: string, entry: ManifestSong, withStems: boolean): Promise<void> {
  const library = useLibraryStore.getState()
  const payloadBytes = await window.api.driveDownload(entry.json.fileId)
  const payload = JSON.parse(new TextDecoder().decode(payloadBytes)) as SongPayload
  const files: Array<{ stemName: string; bytes: Uint8Array }> = []
  if (withStems) {
    for (const [stemName, meta] of Object.entries(entry.stems ?? {})) {
      files.push({ stemName, bytes: await window.api.driveDownload(meta.fileId) })
    }
  }
  let cover: Uint8Array | undefined
  if (entry.cover) cover = await window.api.driveDownload(entry.cover.fileId)
  await library.deleteSongLocal(slug)
  await library.upsertRemoteSong({ ...payload, name: slug }, files, cover)
}

/** Apply a remote payload's metadata to a local (remote-only) record without touching stems. */
async function refreshRemoteSongMeta(record: SongRecord, entry: ManifestSong): Promise<void> {
  const payloadBytes = await window.api.driveDownload(entry.json.fileId)
  const payload = JSON.parse(new TextDecoder().decode(payloadBytes)) as SongPayload
  await updateSong(record.name, {
    createdAt: payload.createdAt,
    lastOpened: payload.lastOpened,
    duration: payload.duration,
    stems: Object.fromEntries(payload.stems.map((stemName) => [stemName, null])),
  })
  useLibraryStore.getState().replaceRecord({
    ...record,
    createdAt: payload.createdAt,
    lastOpened: payload.lastOpened,
    duration: payload.duration,
    stems: Object.fromEntries(payload.stems.map((stemName) => [stemName, null])),
  })
}

/** Upload one local song completely (new song, or first sync). */
async function pushSong(record: SongRecord): Promise<ManifestSong> {
  if (record.remoteOnly) throw new Error(`Cannot back up "${record.name}": its stems are not downloaded.`)
  const payload = songPayload(record)
  const jsonBytes = encodeJson(payload)
  const json = await uploadFile(songJsonName(record.name), 'application/json', jsonBytes, await sha256Hex(jsonBytes))
  const stems: Record<string, ManifestFile> = {}
  for (const [stemName, fileId] of Object.entries(record.stems)) {
    // Stems are never null on the push path (guarded above); skip defensively.
    if (fileId === null) continue
    const local = await getLocalFile(fileId)
    if (!local) continue
    const sha = await sha256Hex(local.bytes, snapshotKey(local.fileId, local.size))
    stems[stemName] = await uploadFile(stemFileName(record.name, stemName), local.mime, local.bytes, sha)
  }
  let cover: ManifestFile | undefined
  if (record.coverFileId) {
    const local = await getLocalFile(record.coverFileId)
    if (local) {
      const sha = await sha256Hex(local.bytes, snapshotKey(local.fileId, local.size))
      cover = await uploadFile(coverFileName(record.name), local.mime, local.bytes, sha)
    }
  }
  return { name: record.name, json, stems, ...(cover ? { cover } : {}) }
}

/** Reconcile a song that exists on both sides, returning its manifest entry. */
async function reconcileSong(
  record: SongRecord,
  entry: ManifestSong,
  snapshotSong: ManifestSong | undefined,
  conflicts?: string[],
): Promise<ManifestSong> {
  const remoteStems = entry.stems ?? {}
  const snapshotStems = snapshotSong?.stems ?? {}

  // Remote-only song: stems live on Drive; keep those entries authoritative.
  if (record.remoteOnly) {
    const jsonBytes = encodeJson(songPayload(record))
    const jsonResult = await reconcileFile({
      name: songJsonName(record.name),
      local: { fileId: 'json', bytes: jsonBytes, mime: 'application/json', size: jsonBytes.length },
      remote: entry.json,
      snapshot: snapshotSong?.json,
    })
    if (jsonResult.conflict) {
      conflicts?.push(record.name)
      return entry
    }
    if (jsonResult.repull) await refreshRemoteSongMeta(record, entry)
    let cover = entry.cover
    if (record.coverFileId && entry.cover) {
      const local = await getLocalFile(record.coverFileId)
      const coverResult = await reconcileFile({
        name: coverFileName(record.name),
        local,
        remote: entry.cover,
        snapshot: snapshotSong?.cover,
      })
      if (coverResult.conflict) {
        conflicts?.push(record.name)
        return entry
      }
      if (coverResult.repull && local) {
        const bytes = await window.api.driveDownload(entry.cover.fileId)
        await useLibraryStore.getState().applyStemFiles(record.name, [], bytes)
      }
      cover = coverResult.file
    }
    return { name: record.name, json: jsonResult.file, stems: { ...remoteStems }, ...(cover ? { cover } : {}) }
  }

  const stems: Record<string, ManifestFile> = {}
  const removedRemote: string[] = []
  let repull = false
  let conflict = false

  for (const [stemName, fileId] of Object.entries(record.stems)) {
    if (fileId === null) continue // Evicted stems are handled by the remote-only branch.
    const local = await getLocalFile(fileId)
    const result = await reconcileFile({
      name: stemFileName(record.name, stemName),
      local,
      remote: remoteStems[stemName],
      snapshot: snapshotStems[stemName],
    })
    if (result.conflict) conflict = true
    if (result.repull) repull = true
    stems[stemName] = result.file
  }
  // Remote stems the local song no longer has (deleted here) → delete remotely.
  for (const [stemName, meta] of Object.entries(remoteStems)) {
    if (!(stemName in record.stems)) removedRemote.push(meta.fileId)
  }

  let cover: ManifestFile | undefined
  if (record.coverFileId) {
    const local = await getLocalFile(record.coverFileId)
    const result = await reconcileFile({
      name: coverFileName(record.name),
      local,
      remote: entry.cover,
      snapshot: snapshotSong?.cover,
    })
    if (result.conflict) conflict = true
    if (result.repull) repull = true
    cover = result.file
  } else if (entry.cover) {
    removedRemote.push(entry.cover.fileId)
  }

  if (conflict) {
    conflicts?.push(record.name)
    return entry
  }

  if (repull) {
    // The remote changed this song while it stayed the same locally.
    await Promise.allSettled(removedRemote.map((fileId) => window.api.driveDelete(fileId)))
    const pulledEntry = pruneRemoved(entry, removedRemote)
    await pullSong(record.name, pulledEntry, true)
    return pulledEntry
  }

  // Song metadata: regenerate locally, reconcile like any other file.
  const payload = songPayload(record)
  const jsonBytes = encodeJson(payload)
  const jsonResult = await reconcileFile({
    name: songJsonName(record.name),
    local: { fileId: 'json', bytes: jsonBytes, mime: 'application/json', size: jsonBytes.length },
    remote: entry.json,
    snapshot: snapshotSong?.json,
  })
  if (jsonResult.conflict) {
    conflicts?.push(record.name)
    return entry
  }
  if (jsonResult.repull) {
    await Promise.allSettled(removedRemote.map((fileId) => window.api.driveDelete(fileId)))
    const pulledEntry = pruneRemoved(entry, removedRemote)
    await pullSong(record.name, pulledEntry, true)
    return pulledEntry
  }

  await Promise.allSettled(removedRemote.map((fileId) => window.api.driveDelete(fileId)))
  return { name: record.name, json: jsonResult.file, stems, ...(cover ? { cover } : {}) }
}

/** Copy of a manifest entry without any files scheduled for remote deletion. */
function pruneRemoved(entry: ManifestSong, removedRemote: string[]): ManifestSong {
  const removed = new Set(removedRemote)
  return {
    ...entry,
    stems: Object.fromEntries(Object.entries(entry.stems ?? {}).filter(([, meta]) => !removed.has(meta.fileId))),
    ...(entry.cover && !removed.has(entry.cover.fileId) ? { cover: entry.cover } : {}),
  }
}

/** Song slugs present in the last synced manifest (the "backed up" set). */
export const syncedSongNames = async (): Promise<Set<string>> => {
  const snapshot = await getKv<Manifest>(MANIFEST_SNAPSHOT_KEY)
  return new Set(Object.keys(snapshot?.songs ?? {}))
}

/** Slugs this device keeps out of Drive backup; they still sync as deletions. */
const excludedSlugs = async (): Promise<Set<string>> => new Set((await getKv<string[]>(EXCLUDED_KEY)) ?? [])

async function setExcludedSlugs(slugs: Set<string>): Promise<void> {
  await setKv(EXCLUDED_KEY, [...slugs])
}

/** Delete a song's remote files and drop its manifest entry in one pass. */
async function deleteSongRemotely(manifest: Manifest, entry: ManifestSong): Promise<Manifest> {
  const fileIds = [
    entry.json.fileId,
    ...Object.values(entry.stems ?? {}).map((meta) => meta.fileId),
    ...(entry.cover ? [entry.cover.fileId] : []),
  ]
  await Promise.allSettled(fileIds.map((fileId) => window.api.driveDelete(fileId)))
  const songs = { ...manifest.songs }
  delete songs[entry.name]
  return { ...manifest, songs }
}

/** Upload the manifest back to Drive and refresh the local snapshot. */
async function persistManifest(manifest: Manifest, manifestFileId?: string): Promise<Set<string>> {
  const bytes = encodeJson(manifest)
  const uploaded = await uploadFile(MANIFEST_NAME, 'application/json', bytes, await sha256Hex(bytes), manifestFileId)
  await setKv(MANIFEST_SNAPSHOT_KEY, manifest)
  await setKv(MANIFEST_FILE_ID_KEY, uploaded.fileId)
  return new Set(Object.keys(manifest.songs))
}

/** Shared head of the per-song operations: connection check + remote manifest. */
async function loadRemoteManifest(): Promise<{ manifest: Manifest; manifestFileId?: string }> {
  const status = await window.api.driveStatus()
  if (!status.connected) throw new Error('Google Drive is not connected.')
  // Prefer the persisted fileId; fall back to searching by name.
  const persistedFileId = await getKv<string>(MANIFEST_FILE_ID_KEY)
  if (persistedFileId) {
    try {
      const bytes = await window.api.driveDownload(persistedFileId)
      const manifest = parseManifest(bytes)
      return { manifest, manifestFileId: persistedFileId }
    } catch {
      // Stale fileId; fall through to search by name.
    }
  }
  const files = await window.api.driveList()
  const manifestFile = files.find((file) => file.name === MANIFEST_NAME)
  const manifest = manifestFile ? parseManifest(await window.api.driveDownload(manifestFile.id)) : EMPTY_MANIFEST
  if (manifestFile) await setKv(MANIFEST_FILE_ID_KEY, manifestFile.id)
  return { manifest, ...(manifestFile ? { manifestFileId: manifestFile.id } : {}) }
}

/**
 * Remove one song's backup from Drive ("Remove from Google Drive").
 * Keeps the local copy, deletes the remote files, and remembers the slug so
 * future syncs stop backing it up from this device. Returns the synced set.
 */
export async function removeSongFromDrive(slug: string): Promise<Set<string>> {
  const record = useLibraryStore.getState().records.get(slug)
  if (record?.remoteOnly) throw new Error(`Download "${slug}" before removing its backup: it has no local copy.`)
  const excluded = await excludedSlugs()
  excluded.add(slug)
  await setExcludedSlugs(excluded)

  const { manifest, manifestFileId } = await loadRemoteManifest()
  const entry = manifest.songs[slug]
  if (!entry) return new Set(Object.keys(manifest.songs))
  return persistManifest(await deleteSongRemotely(manifest, entry), manifestFileId)
}

/**
 * Download a remote-only song's stems (and cover, when missing) from Drive
 * into the local library, reporting progress 0..1 per stem.
 */
export async function downloadSongToLibrary(slug: string, onProgress?: (percent: number) => void): Promise<void> {
  const library = useLibraryStore.getState()
  const record = library.records.get(slug)
  if (!record) throw new Error(`"${slug}" is not in the local library.`)
  if (!record.remoteOnly) return
  const entry = (await getKv<Manifest>(MANIFEST_SNAPSHOT_KEY))?.songs?.[slug]
  if (!entry) throw new Error(`"${slug}" has no backup on Google Drive.`)
  const status = await window.api.driveStatus()
  if (!status.connected) throw new Error('Google Drive is not connected.')

  const stemEntries = Object.entries(entry.stems ?? {})
  const files: Array<{ stemName: string; bytes: Uint8Array }> = []
  let done = 0
  for (const [stemName, meta] of stemEntries) {
    files.push({ stemName, bytes: await window.api.driveDownload(meta.fileId) })
    done += 1
    onProgress?.(stemEntries.length ? done / stemEntries.length : 1)
  }
  let cover: Uint8Array | undefined
  if (entry.cover && !record.coverFileId) cover = await window.api.driveDownload(entry.cover.fileId)
  await library.applyStemFiles(slug, files, cover)
}

/**
 * True when the song can free its local stems: it has one, is fully local,
 * and a backup exists on Drive (in the last synced manifest, not excluded).
 */
export async function canEvictSong(slug: string): Promise<boolean> {
  const record = useLibraryStore.getState().records.get(slug)
  if (!record || record.remoteOnly) return false
  if (!(await getKv<Manifest>(MANIFEST_SNAPSHOT_KEY))?.songs?.[slug]) return false
  return !(await excludedSlugs()).has(slug)
}

/**
 * Rename a remote-only song on Drive: the json is re-uploaded with the new
 * name while the stem/cover files keep their ids (content is immutable), and
 * the manifest entry moves from the old slug to the new one. Idempotent: a
 * retried call picks up the entry wherever the previous attempt left it.
 */
export async function renameSongOnDrive(oldName: string, newName: string): Promise<Set<string>> {
  const library = useLibraryStore.getState()
  const record = library.records.get(oldName) ?? library.records.get(newName)
  if (!record) throw new Error(`"${oldName}" is not in the local library.`)

  const { manifest, manifestFileId } = await loadRemoteManifest()
  const oldEntry = manifest.songs[oldName]
  const existing = manifest.songs[newName]
  // Neither entry: nothing backed up under either slug; a plain local rename is enough.
  if (!oldEntry && !existing) return new Set(Object.keys(manifest.songs))

  // The json content changes with the name; stems and cover only borrow it.
  const payload: SongPayload = { ...songPayload(record), name: newName }
  const jsonBytes = encodeJson(payload)
  const json =
    existing && record.remoteOnly
      ? existing.json
      : await uploadFile(
          songJsonName(newName),
          'application/json',
          jsonBytes,
          await sha256Hex(jsonBytes),
          oldEntry?.json.fileId ?? existing?.json.fileId,
        )
  const songs = { ...manifest.songs }
  const base = oldEntry ?? existing!
  delete songs[oldName]
  songs[newName] = { name: newName, json, stems: { ...base.stems }, ...(base.cover ? { cover: base.cover } : {}) }
  return persistManifest({ ...manifest, songs }, manifestFileId)
}

/**
 * Back up one song right now ("Sync with Google Drive"): uploads or
 * reconciles just this song against the remote manifest and clears any
 * deletion tombstone or per-device exclusion for it. Returns the synced set.
 */
export async function backupSongToDrive(slug: string): Promise<Set<string>> {
  const record = useLibraryStore.getState().records.get(slug)
  if (!record) throw new Error(`"${slug}" is not in the local library.`)

  const excluded = await excludedSlugs()
  excluded.delete(slug)
  await setExcludedSlugs(excluded)

  const { manifest, manifestFileId } = await loadRemoteManifest()
  const tombstones = { ...manifest.tombstones }
  delete tombstones[slug]

  const entry = manifest.songs[slug]
  const song = entry
    ? await reconcileSong(record, entry, (await getKv<Manifest>(MANIFEST_SNAPSHOT_KEY))?.songs?.[slug])
    : await pushSong(record)
  return persistManifest({ ...manifest, tombstones, songs: { ...manifest.songs, [slug]: song } }, manifestFileId)
}

/** Run one full two-way sync. Throws on any failure; the caller owns state. Returns the synced song slugs. */
export async function syncLibrary(): Promise<{ syncedNames: Set<string>; conflicts: string[] }> {
  const status = await window.api.driveStatus()
  if (!status.connected) throw new Error('Google Drive is not connected.')

  const library = useLibraryStore.getState()
  const remoteFiles = await window.api.driveList()
  const byName = new Map(remoteFiles.map((file) => [file.name, file]))

  const manifestFile = byName.get(MANIFEST_NAME)
  const manifest = manifestFile
    ? parseManifest(await window.api.driveDownload(manifestFile.id))
    : { ...EMPTY_MANIFEST, songs: {}, tombstones: {} }
  const snapshot = (await getKv<Manifest>(MANIFEST_SNAPSHOT_KEY)) ?? EMPTY_MANIFEST
  const excluded = await excludedSlugs()

  // --- Tombstones ---
  const pending = await getPendingTombstones()
  const tombstones: Record<string, number> = { ...manifest.tombstones }
  for (const [slug, deletedAt] of Object.entries(pending)) {
    tombstones[slug] = Math.max(tombstones[slug] ?? 0, deletedAt)
  }
  const removedSongs = new Set<string>()
  for (const [slug, deletedAt] of Object.entries(tombstones)) {
    const record = library.records.get(slug)
    if (!record) {
      // Deleted (here or elsewhere); drop any stale manifest entry.
      removedSongs.add(slug)
      continue
    }
    if (record.createdAt > deletedAt) {
      // Re-imported after the deletion: the tombstone no longer applies.
      delete tombstones[slug]
      continue
    }
    // Another device deleted this song → delete it locally.
    await library.deleteSongLocal(slug)
    removedSongs.add(slug)
  }

  // --- Pull songs that only exist remotely ---
  // New remote songs land as metadata + cover only; their stems download
  // on demand when the user opens them.
  for (const [slug, entry] of Object.entries(manifest.songs)) {
    if (removedSongs.has(slug) || library.records.has(slug)) continue
    if (excluded.has(slug)) continue // This device opted out of this song's backup.
    await pullSong(slug, entry, false)
  }

  // --- Reconcile/push local songs ---
  const localRecords = [...useLibraryStore.getState().records.values()]
  const conflicts: string[] = []
  const songs: Record<string, ManifestSong> = {}
  const excludedRemovals: ManifestSong[] = []
  for (const [slug, entry] of Object.entries(manifest.songs)) {
    if (removedSongs.has(slug)) continue
    if (excluded.has(slug)) {
      // Opted out here: strip the stale remote backup (files + entry).
      excludedRemovals.push(entry)
      continue
    }
    songs[slug] = entry
  }
  for (const record of localRecords) {
    if (tombstones[record.name] !== undefined || excluded.has(record.name)) continue
    const entry = manifest.songs[record.name]
    // A remote-only song with no manifest entry cannot be pushed (no local stems).
    if (record.remoteOnly && !entry) continue
    const snapshotSong = snapshot.songs?.[record.name]
    songs[record.name] = entry ? await reconcileSong(record, entry, snapshotSong, conflicts) : await pushSong(record)
  }
  await Promise.allSettled(
    excludedRemovals
      .flatMap((entry) => [
        entry.json.fileId,
        ...Object.values(entry.stems ?? {}).map((meta) => meta.fileId),
        ...(entry.cover ? [entry.cover.fileId] : []),
      ])
      .map((fileId) => window.api.driveDelete(fileId)),
  )

  // --- Manifest + bookkeeping ---
  const finalManifest: Manifest = { version: MANIFEST_VERSION, songs, tombstones }
  const manifestBytes = encodeJson(finalManifest)
  const uploaded = await uploadFile(
    MANIFEST_NAME,
    'application/json',
    manifestBytes,
    await sha256Hex(manifestBytes),
    manifestFile?.id,
  )
  await setKv(MANIFEST_SNAPSHOT_KEY, finalManifest)
  await setKv(MANIFEST_FILE_ID_KEY, uploaded.fileId)
  await clearAllTombstones()
  await setKv(LAST_SYNCED_KEY, Date.now())
  return { syncedNames: new Set(Object.keys(songs)), conflicts }
}

/** Last successful sync time (epoch ms), if any. */
export const lastSyncedAt = async (): Promise<number | undefined> => (await getKv<number>(LAST_SYNCED_KEY)) ?? undefined
