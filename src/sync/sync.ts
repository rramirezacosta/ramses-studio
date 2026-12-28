import { getFile, getKv, setKv, updateSong } from '../db/db'
import type { RecordId, SongPayload, SongRecord } from '../db/types'
import { useLibraryStore } from '../store/useLibraryStore'
import { clearTombstonesUpTo, getPendingTombstones } from './tombstones'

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

const DRIVE_ID_RE = /^[A-Za-z0-9_-]{1,256}$/
const SHA256_RE = /^[0-9a-f]{64}$/i

const isValidDriveId = (value: unknown): value is string => typeof value === 'string' && DRIVE_ID_RE.test(value)

function validateManifestFile(value: unknown, label: string): ManifestFile {
  if (!value || typeof value !== 'object') throw new Error(`Invalid Drive manifest entry for ${label}.`)
  const raw = value as Record<string, unknown>
  if (!isValidDriveId(raw.fileId)) throw new Error(`Invalid Drive fileId for ${label}.`)
  if (typeof raw.sha256 !== 'string' || !SHA256_RE.test(raw.sha256)) {
    throw new Error(`Invalid SHA-256 digest for ${label}.`)
  }
  if (typeof raw.size !== 'number' || !Number.isFinite(raw.size) || raw.size < 0) {
    throw new Error(`Invalid size for ${label}.`)
  }
  return {
    fileId: raw.fileId,
    sha256: raw.sha256.toLowerCase(),
    size: raw.size,
    ...(typeof raw.modifiedTime === 'string' ? { modifiedTime: raw.modifiedTime } : {}),
  }
}

function parseManifest(bytes: Uint8Array): Manifest {
  const raw = JSON.parse(new TextDecoder().decode(bytes)) as Record<string, unknown>
  if (typeof raw !== 'object' || raw === null || typeof raw.version !== 'number') {
    throw new Error('The Drive library manifest is corrupted.')
  }
  if (raw.version !== MANIFEST_VERSION) {
    throw new Error(`Unsupported Drive library manifest version (${raw.version}). Please update Ramses Studio.`)
  }
  const songs: Record<string, ManifestSong> = Object.create(null)
  if (raw.songs && typeof raw.songs === 'object') {
    for (const [slug, entry] of Object.entries(raw.songs as Record<string, unknown>)) {
      if (!entry || typeof entry !== 'object') continue
      const songObj = entry as Record<string, unknown>
      const json = validateManifestFile(songObj.json, `${slug}.json`)
      const stems: Record<string, ManifestFile> = Object.create(null)
      if (songObj.stems && typeof songObj.stems === 'object') {
        for (const [stemName, stemMeta] of Object.entries(songObj.stems as Record<string, unknown>)) {
          if (!stemName) continue
          stems[stemName] = validateManifestFile(stemMeta, `${slug}/${stemName}`)
        }
      }
      const cover = songObj.cover !== undefined ? validateManifestFile(songObj.cover, `${slug}/cover`) : undefined
      songs[slug] = { name: slug, json, stems, ...(cover ? { cover } : {}) }
    }
  }
  const tombstones: Record<string, number> = Object.create(null)
  if (raw.tombstones && typeof raw.tombstones === 'object') {
    for (const [slug, deletedAt] of Object.entries(raw.tombstones as Record<string, unknown>)) {
      if (typeof deletedAt === 'number' && Number.isFinite(deletedAt)) {
        tombstones[slug] = deletedAt
      }
    }
  }
  return { version: raw.version, songs, tombstones }
}

function parseSongPayload(bytes: Uint8Array, expectedSlug: string): SongPayload {
  const raw = JSON.parse(new TextDecoder().decode(bytes)) as Record<string, unknown>
  if (!raw || typeof raw !== 'object') throw new Error(`Corrupted Drive metadata for "${expectedSlug}".`)
  const stems = Array.isArray(raw.stems)
    ? raw.stems.filter((s): s is string => typeof s === 'string' && s.length > 0)
    : []
  return {
    name: expectedSlug,
    createdAt: typeof raw.createdAt === 'number' && Number.isFinite(raw.createdAt) ? raw.createdAt : Date.now(),
    lastOpened: typeof raw.lastOpened === 'number' && Number.isFinite(raw.lastOpened) ? raw.lastOpened : 0,
    duration: typeof raw.duration === 'number' && Number.isFinite(raw.duration) && raw.duration >= 0 ? raw.duration : 0,
    stems,
  }
}

async function downloadVerified(meta: ManifestFile, label: string): Promise<Uint8Array> {
  if (!isValidDriveId(meta.fileId)) throw new Error(`Invalid Drive fileId for ${label}.`)
  const bytes = await window.api.driveDownload(meta.fileId)
  if (meta.sha256) {
    const actual = await sha256Hex(bytes)
    if (actual !== meta.sha256.toLowerCase()) {
      throw new Error(`Checksum mismatch downloading ${label} from Google Drive.`)
    }
  }
  return bytes
}

const encodeJson = (value: unknown): Uint8Array => new TextEncoder().encode(JSON.stringify(value))

async function uploadFile(
  name: string,
  mimeType: string,
  bytes: Uint8Array,
  sha256: string,
  fileId?: string,
): Promise<ManifestFile> {
  if (fileId && !isValidDriveId(fileId)) throw new Error(`Invalid Drive fileId for ${name}.`)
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
  mime: string
  size: number
  /** Whether `fileId:size` uniquely identifies immutable blob content for hash caching. */
  cacheHash?: boolean
  bytes?: Uint8Array
  loadBytes: () => Promise<Uint8Array>
}

async function getLocalFile(fileId: RecordId): Promise<LocalFile | undefined> {
  const file = await getFile(fileId)
  if (!file) return undefined
  let loaded: Uint8Array | undefined
  return {
    fileId,
    mime: file.mime,
    size: file.size,
    cacheHash: true,
    loadBytes: async () => {
      if (!loaded) loaded = new Uint8Array(await file.blob.arrayBuffer())
      return loaded
    },
  }
}

function inMemoryJsonFile(bytes: Uint8Array): LocalFile {
  return {
    fileId: 'json',
    mime: 'application/json',
    size: bytes.length,
    // Never cache hashes under synthetic 'json:<len>' keys: different songs or
    // edits of equal byte length would collide and corrupt diffing.
    cacheHash: false,
    bytes,
    loadBytes: async () => bytes,
  }
}

async function hashLocalFile(local: LocalFile): Promise<string> {
  if (local.cacheHash) {
    const key = snapshotKey(local.fileId, local.size)
    const cache = await hashCache()
    const cached = cache[key]
    if (cached) return cached
    const bytes = await local.loadBytes()
    const hex = await sha256Hex(bytes)
    cache[key] = hex
    await setKv(HASH_CACHE_KEY, cache)
    return hex
  }
  return sha256Hex(await local.loadBytes())
}

/**
 * Metadata of a record as exchanged with Drive.
 * Excludes per-device `lastOpened` (fixed to 0 in synced payload) so simply
 * playing a song on two devices never triggers false conflicts or full stem re-pulls.
 */
function songPayload(record: SongRecord): SongPayload {
  return {
    name: record.name,
    createdAt: record.createdAt,
    lastOpened: 0,
    duration: record.duration,
    stems: Object.keys(record.stems).sort(),
  }
}

/**
 * Reconcile one file against its remote and snapshot entries.
 * A side that matches the snapshot is unchanged; when both changed, a conflict
 * is surfaced. Returns the final manifest entry, optionally with `repull` when
 * the remote changed and the local side did not.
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
    const sha = localSha ?? (await hashLocalFile(local))
    const bytes = await local.loadBytes()
    return { file: await uploadFile(name, local.mime, bytes, sha) }
  }
  const sha = localSha ?? (await hashLocalFile(local))
  if (remote.sha256 === sha) return { file: remote }
  // Locally unchanged since the snapshot: the remote changed → re-pull.
  if (snapshot?.sha256 === sha) return { file: remote, repull: true }
  // Both sides diverged since the snapshot: surface a conflict instead of silently overwriting.
  if (snapshot?.sha256 && snapshot.sha256 !== remote.sha256 && snapshot.sha256 !== sha && remote.sha256 !== sha) {
    return { file: remote, conflict: true }
  }
  // Local changed (first sync or remote unchanged): upload local version.
  const bytes = await local.loadBytes()
  return { file: await uploadFile(name, local.mime, bytes, sha, remote.fileId) }
}

/**
 * Pull one song's metadata (and cover) from Drive. With `withStems` the stem
 * blobs come along too (full local copy); without them the song lands as
 * remote-only and its stems download on demand when the user opens it.
 */
async function pullSong(slug: string, entry: ManifestSong, withStems: boolean): Promise<void> {
  const library = useLibraryStore.getState()
  const payloadBytes = await downloadVerified(entry.json, `${slug}.json`)
  const payload = parseSongPayload(payloadBytes, slug)
  const files: Array<{ stemName: string; bytes: Uint8Array }> = []
  if (withStems) {
    for (const [stemName, meta] of Object.entries(entry.stems ?? {})) {
      files.push({ stemName, bytes: await downloadVerified(meta, `${slug}/${stemName}`) })
    }
  }
  let cover: Uint8Array | undefined
  if (entry.cover) cover = await downloadVerified(entry.cover, `${slug}/cover`)
  const existing = library.records.get(slug)
  const mergedLastOpened = Math.max(existing?.lastOpened ?? 0, payload.lastOpened)
  await library.upsertRemoteSong({ ...payload, name: slug, lastOpened: mergedLastOpened }, files, cover)
}

/** Apply a remote payload's metadata to a local record without deleting local stems. */
async function refreshRemoteSongMeta(record: SongRecord, entry: ManifestSong): Promise<void> {
  const payloadBytes = await downloadVerified(entry.json, `${record.name}.json`)
  const payload = parseSongPayload(payloadBytes, record.name)
  const nextStems = record.remoteOnly
    ? Object.fromEntries(payload.stems.map((stemName) => [stemName, null]))
    : record.stems
  const lastOpened = Math.max(record.lastOpened, payload.lastOpened)
  await updateSong(record.name, {
    createdAt: payload.createdAt,
    lastOpened,
    duration: payload.duration,
    stems: nextStems,
  })
  useLibraryStore.getState().replaceRecord({
    ...record,
    createdAt: payload.createdAt,
    lastOpened,
    duration: payload.duration,
    stems: nextStems,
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
    if (fileId === null) {
      throw new Error(`Cannot back up "${record.name}": stem "${stemName}" is not downloaded locally.`)
    }
    const local = await getLocalFile(fileId)
    if (!local) throw new Error(`Cannot back up "${record.name}": missing local blob for stem "${stemName}".`)
    const sha = await hashLocalFile(local)
    const bytes = await local.loadBytes()
    stems[stemName] = await uploadFile(stemFileName(record.name, stemName), local.mime, bytes, sha)
  }
  let cover: ManifestFile | undefined
  if (record.coverFileId) {
    const local = await getLocalFile(record.coverFileId)
    if (local) {
      const sha = await hashLocalFile(local)
      const bytes = await local.loadBytes()
      cover = await uploadFile(coverFileName(record.name), local.mime, bytes, sha)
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
  const hasNullStems = Object.values(record.stems).some((fileId) => fileId === null)

  // Remote-only song (or any record with missing/evicted local stems):
  // stems live on Drive; keep those entries authoritative so we never wipe them.
  if (record.remoteOnly || hasNullStems) {
    const jsonBytes = encodeJson(songPayload(record))
    const jsonResult = await reconcileFile({
      name: songJsonName(record.name),
      local: inMemoryJsonFile(jsonBytes),
      remote: entry.json,
      snapshot: snapshotSong?.json,
    })
    if (jsonResult.conflict) {
      conflicts?.push(record.name)
      return entry
    }
    if (jsonResult.repull) await refreshRemoteSongMeta(record, entry)
    let cover = entry.cover
    if (entry.cover) {
      if (record.coverFileId) {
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
        if (coverResult.repull) {
          const bytes = await downloadVerified(entry.cover, `${record.name}/cover`)
          await useLibraryStore.getState().applyStemFiles(record.name, [], bytes)
        }
        cover = coverResult.file
      } else {
        // Cover was added remotely after initial remote-only pull.
        const bytes = await downloadVerified(entry.cover, `${record.name}/cover`)
        await useLibraryStore.getState().applyStemFiles(record.name, [], bytes)
      }
    }
    return { name: record.name, json: jsonResult.file, stems: { ...remoteStems }, ...(cover ? { cover } : {}) }
  }

  const stems: Record<string, ManifestFile> = {}
  const removedRemote: string[] = []
  let repull = false
  let conflict = false

  for (const [stemName, fileId] of Object.entries(record.stems)) {
    if (fileId === null) continue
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
    if (!Object.prototype.hasOwnProperty.call(record.stems, stemName)) removedRemote.push(meta.fileId)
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
    // The remote changed stem/cover data while it stayed the same locally.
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
    local: inMemoryJsonFile(jsonBytes),
    remote: entry.json,
    snapshot: snapshotSong?.json,
  })
  if (jsonResult.conflict) {
    conflicts?.push(record.name)
    return entry
  }
  if (jsonResult.repull) {
    // Metadata-only remote update: refresh metadata in place instead of
    // deleting and re-downloading all stems.
    await refreshRemoteSongMeta(record, entry)
    await Promise.allSettled(removedRemote.map((fileId) => window.api.driveDelete(fileId)))
    return { name: record.name, json: jsonResult.file, stems, ...(cover ? { cover } : {}) }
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

function latestManifestFile(files: Array<{ id: string; name: string; modifiedTime?: string }>) {
  const candidates = files.filter((file) => file.name === MANIFEST_NAME)
  if (candidates.length <= 1) return candidates[0]
  return [...candidates].sort((a, b) => (b.modifiedTime ?? '').localeCompare(a.modifiedTime ?? ''))[0]
}

/** Shared head of the per-song operations: connection check + remote manifest. */
async function loadRemoteManifest(): Promise<{ manifest: Manifest; manifestFileId?: string }> {
  const status = await window.api.driveStatus()
  if (!status.connected) throw new Error('Google Drive is not connected.')
  // Prefer the persisted fileId; fall back to searching by name.
  const persistedFileId = await getKv<string>(MANIFEST_FILE_ID_KEY)
  if (persistedFileId && isValidDriveId(persistedFileId)) {
    try {
      const bytes = await window.api.driveDownload(persistedFileId)
      const manifest = parseManifest(bytes)
      return { manifest, manifestFileId: persistedFileId }
    } catch {
      // Stale fileId; fall through to search by name.
    }
  }
  const files = await window.api.driveList()
  const manifestFile = latestManifestFile(files)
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
    files.push({ stemName, bytes: await downloadVerified(meta, `${slug}/${stemName}`) })
    done += 1
    onProgress?.(stemEntries.length ? done / stemEntries.length : 1)
  }
  let cover: Uint8Array | undefined
  if (entry.cover && !record.coverFileId) cover = await downloadVerified(entry.cover, `${slug}/cover`)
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
  const tombstones = { ...manifest.tombstones }
  const base = oldEntry ?? existing!
  delete songs[oldName]
  delete tombstones[newName]
  tombstones[oldName] = Date.now()
  songs[newName] = { name: newName, json, stems: { ...base.stems }, ...(base.cover ? { cover: base.cover } : {}) }
  return persistManifest({ ...manifest, songs, tombstones }, manifestFileId)
}

/** Force-upload the local copy of a song over any conflicting remote copy. */
export async function forceUploadSongToDrive(slug: string): Promise<Set<string>> {
  const record = useLibraryStore.getState().records.get(slug)
  if (!record) throw new Error(`"${slug}" is not in the local library.`)
  if (record.remoteOnly) throw new Error(`Cannot keep local copy of "${slug}": stems are not downloaded.`)

  const excluded = await excludedSlugs()
  excluded.delete(slug)
  await setExcludedSlugs(excluded)

  const { manifest, manifestFileId } = await loadRemoteManifest()
  const oldEntry = manifest.songs[slug]
  const pushed = await pushSong(record)
  const tombstones = { ...manifest.tombstones }
  delete tombstones[slug]
  const synced = await persistManifest(
    { ...manifest, tombstones, songs: { ...manifest.songs, [slug]: pushed } },
    manifestFileId,
  )
  // Delete superseded remote blobs only after the new manifest commits.
  if (oldEntry) {
    const oldIds = [
      oldEntry.json.fileId,
      ...Object.values(oldEntry.stems ?? {}).map((meta) => meta.fileId),
      ...(oldEntry.cover ? [oldEntry.cover.fileId] : []),
    ]
    await Promise.allSettled(oldIds.map((fileId) => window.api.driveDelete(fileId)))
  }
  return synced
}

/** Force-pull the remote copy of a song, replacing the local copy atomically. */
export async function forcePullSongFromDrive(slug: string): Promise<Set<string>> {
  const { manifest } = await loadRemoteManifest()
  const entry = manifest.songs[slug]
  if (!entry) throw new Error(`"${slug}" no longer exists on Google Drive.`)
  const local = useLibraryStore.getState().records.get(slug)
  await pullSong(slug, entry, !local?.remoteOnly)
  await setKv(MANIFEST_SNAPSHOT_KEY, manifest)
  return new Set(Object.keys(manifest.songs))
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
  const conflicts: string[] = []
  const song = entry
    ? await reconcileSong(record, entry, (await getKv<Manifest>(MANIFEST_SNAPSHOT_KEY))?.songs?.[slug], conflicts)
    : await pushSong(record)
  if (conflicts.length > 0) {
    throw new Error(`Sync conflict detected for "${slug}". Run Sync now to resolve it.`)
  }
  return persistManifest({ ...manifest, tombstones, songs: { ...manifest.songs, [slug]: song } }, manifestFileId)
}

/** Run one full two-way sync. Throws on any failure; the caller owns state. Returns the synced song slugs. */
export async function syncLibrary(): Promise<{ syncedNames: Set<string>; conflicts: string[] }> {
  const status = await window.api.driveStatus()
  if (!status.connected) throw new Error('Google Drive is not connected.')

  const library = useLibraryStore.getState()
  const remoteFiles = await window.api.driveList()
  const manifestFile = latestManifestFile(remoteFiles)
  const manifest: Manifest = manifestFile
    ? parseManifest(await window.api.driveDownload(manifestFile.id))
    : {
        ...EMPTY_MANIFEST,
        songs: Object.create(null) as Record<string, ManifestSong>,
        tombstones: Object.create(null) as Record<string, number>,
      }
  const snapshot = (await getKv<Manifest>(MANIFEST_SNAPSHOT_KEY)) ?? EMPTY_MANIFEST
  const excluded = await excludedSlugs()

  // --- Tombstones ---
  const pending = await getPendingTombstones()
  const tombstones: Record<string, number> = Object.assign(Object.create(null), manifest.tombstones)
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
  const songs: Record<string, ManifestSong> = Object.create(null)
  const obsoleteRemoteEntries: ManifestSong[] = []
  for (const [slug, entry] of Object.entries(manifest.songs)) {
    if (removedSongs.has(slug)) {
      // Song was tombstoned: schedule its remote blobs for cleanup after commit.
      obsoleteRemoteEntries.push(entry)
      continue
    }
    if (excluded.has(slug)) {
      // Opted out here: strip the stale remote backup (files + entry).
      obsoleteRemoteEntries.push(entry)
      continue
    }
    songs[slug] = entry
  }
  for (const record of localRecords) {
    // Re-check live library state in case the user deleted this song mid-sync.
    const liveRecord = useLibraryStore.getState().records.get(record.name)
    if (!liveRecord) continue
    if (tombstones[liveRecord.name] !== undefined || excluded.has(liveRecord.name)) continue
    const entry = manifest.songs[liveRecord.name]
    // A remote-only song with no manifest entry cannot be pushed (no local stems).
    if (liveRecord.remoteOnly && !entry) continue
    const snapshotSong = snapshot.songs?.[liveRecord.name]
    songs[liveRecord.name] = entry
      ? await reconcileSong(liveRecord, entry, snapshotSong, conflicts)
      : await pushSong(liveRecord)
  }

  // --- Manifest + bookkeeping ---
  const finalManifest: Manifest = { version: MANIFEST_VERSION, songs: { ...songs }, tombstones: { ...tombstones } }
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
  // Only clear tombstones that were included in this committed manifest,
  // preserving any deletion made by the user while the sync was in flight.
  await clearTombstonesUpTo(pending)
  await setKv(LAST_SYNCED_KEY, Date.now())

  // Clean up remote blobs for tombstoned & excluded songs only after manifest commit.
  await Promise.allSettled(
    obsoleteRemoteEntries
      .flatMap((entry) => [
        entry.json.fileId,
        ...Object.values(entry.stems ?? {}).map((meta) => meta.fileId),
        ...(entry.cover ? [entry.cover.fileId] : []),
      ])
      .map((fileId) => window.api.driveDelete(fileId)),
  )
  return { syncedNames: new Set(Object.keys(songs)), conflicts }
}

/** Last successful sync time (epoch ms), if any. */
export const lastSyncedAt = async (): Promise<number | undefined> => (await getKv<number>(LAST_SYNCED_KEY)) ?? undefined
