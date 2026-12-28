/**
 * Native implementation of the `window.api` bridge declared in
 * `src/types/platform.d.ts`. Importing this module for its side effects installs
 * the adapter before the renderer modules that read `window.api` are evaluated.
 *
 * Separation, YouTube and Drive run natively in Rust; the updater is still a
 * placeholder (phase 5). Every method matches the `window.api` contract the
 * shared renderer expects.
 */
import { invoke } from '@tauri-apps/api/core'
import { listen } from '@tauri-apps/api/event'
import type { DriveFileMeta, DriveUploadRequest, ModelStatus, SeparationResult } from '../types/platform'
import type { StereoAudio, StemName } from '../components/stemsplitter/types'

type WindowButton = 'minimize' | 'maximize' | 'close'
type ImportProgress = { progress: number; currentSegment: number; totalSegments: number }
type UpdaterState = { status: string; version?: string; message?: string }

export const isTauri = typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window

/** `listen()` resolves asynchronously; return an unsubscribe handle immediately. */
function subscribe<T>(event: string, listener: (payload: T) => void): () => void {
  let unlisten: (() => void) | undefined
  let cancelled = false
  void listen<T>(event, ({ payload }) => listener(payload))
    .then((handle) => {
      if (cancelled) handle()
      else unlisten = handle
    })
    .catch(() => undefined)
  return () => {
    cancelled = true
    unlisten?.()
  }
}

/** Send raw bytes as the IPC body; short metadata travels in request headers. */
function invokeRaw<T>(command: string, bytes: Uint8Array, headers: Record<string, string>): Promise<T> {
  return invoke<T>(command, bytes, { headers })
}

function stringifyArg(value: unknown): string {
  if (typeof value === 'string') return value
  if (value instanceof Error) return `${value.name}: ${value.message}\n${value.stack ?? ''}`
  try {
    return JSON.stringify(value) ?? String(value)
  } catch {
    return String(value)
  }
}

/** Mirror renderer logs into the terminal running `tauri dev`. */
function forwardConsoleToCli(): void {
  for (const level of ['log', 'info', 'warn', 'error'] as const) {
    const original = console[level].bind(console)
    console[level] = (...args: unknown[]) => {
      original(...args)
      const message = args.map(stringifyArg).join(' ')
      void invoke<void>('debug_log', { message: `[${level}] ${message}` }).catch(() => undefined)
    }
  }
}

function encodeStemsBody(stems: Array<{ name: string; data: Uint8Array }>): Uint8Array {
  const encoder = new TextEncoder()
  const parts: Uint8Array[] = []
  let total = 0
  for (const stem of stems) {
    const name = encoder.encode(stem.name)
    const nameLength = new Uint8Array(4)
    const dataLength = new Uint8Array(4)
    new DataView(nameLength.buffer).setUint32(0, name.length, true)
    new DataView(dataLength.buffer).setUint32(0, stem.data.byteLength, true)
    parts.push(nameLength, name, dataLength, stem.data)
    total += nameLength.byteLength + name.byteLength + dataLength.byteLength + stem.data.byteLength
  }
  const body = new Uint8Array(total)
  let offset = 0
  for (const part of parts) {
    body.set(part, offset)
    offset += part.byteLength
  }
  return body
}

/** Planar stereo f32 samples for the Rust separation engine (raw IPC body). */
function encodeStereoAudio(audio: StereoAudio): Uint8Array {
  const right = audio.right ?? audio.left
  const leftBytes = new Uint8Array(audio.left.buffer, audio.left.byteOffset, audio.left.byteLength)
  const rightBytes = new Uint8Array(right.buffer, right.byteOffset, right.byteLength)
  const body = new Uint8Array(leftBytes.length + rightBytes.length)
  body.set(leftBytes, 0)
  body.set(rightBytes, leftBytes.length)
  return body
}

if (isTauri) {
  if (import.meta.env.DEV) {
    forwardConsoleToCli()
    console.log('[platform] Tauri bridge installed')
  }
  window.api = {
    prepareImport: () => invoke<{ sourceName: string } | null>('prepare_import'),
    cancelImport: () => invoke<boolean>('cancel_import'),
    prepareYouTubeImport: (url: string) =>
      invoke<{ sourceName: string; thumbnailPath?: string }>('prepare_youtube_import', { url }),
    modelStatus: () => invoke<ModelStatus>('model_status'),
    downloadModel: () => invoke<void>('download_model'),
    separateStems: (audio: StereoAudio) =>
      invokeRaw<SeparationResult>('separate_stems', encodeStereoAudio(audio), {
        'x-sample-rate': String(audio.sampleRate),
      }),
    takeStem: async (jobId: string, name: StemName) =>
      new Uint8Array(await invoke<ArrayBuffer>('take_stem', { jobId, name })),
    discardStems: (jobId: string) => invoke<boolean>('discard_stems', { jobId }),
    exportMix: (songName: string, mp3: Uint8Array) =>
      invokeRaw<string | null>('export_mix', mp3, { 'x-song-name': encodeURIComponent(songName) }),
    exportStems: (songName: string, stems: Array<{ name: string; data: Uint8Array }>) =>
      invokeRaw<string | null>('export_stems', encodeStemsBody(stems), {
        'x-song-name': encodeURIComponent(songName),
      }),
    readFileBuffer: (filePath: string) => invoke<ArrayBuffer>('read_file_buffer', { path: filePath }),
    stageFileBuffer: (fileName: string, bytes: Uint8Array) =>
      invokeRaw<string>('stage_file_buffer', bytes, { 'x-file-name': encodeURIComponent(fileName) }),
    cleanupImport: (paths: string[]) => invoke<void>('cleanup_import', { paths }),
    driveStatus: () => invoke<{ connected: boolean; account?: string }>('drive_status'),
    driveConnect: () => invoke<{ account?: string }>('drive_connect'),
    driveDisconnect: () => invoke<void>('drive_disconnect'),
    driveList: () => invoke<DriveFileMeta[]>('drive_list'),
    driveUpload: (request: DriveUploadRequest) =>
      invokeRaw<{ id: string; modifiedTime?: string }>('drive_upload', request.bytes, {
        'x-name': encodeURIComponent(request.name),
        'x-mime-type': encodeURIComponent(request.mimeType),
        ...(request.fileId ? { 'x-file-id': encodeURIComponent(request.fileId) } : {}),
      }),
    driveDownload: async (fileId: string) => new Uint8Array(await invoke<ArrayBuffer>('drive_download', { fileId })),
    driveDelete: (fileId: string) => invoke<void>('drive_delete', { fileId }),
    getWindowButtonLayout: () => invoke<{ left: WindowButton[]; right: WindowButton[] }>('get_window_button_layout'),
    minimizeWindow: () => invoke<void>('minimize_window'),
    toggleWindowMaximize: () => invoke<boolean>('toggle_window_maximize'),
    closeWindow: () => invoke<void>('close_window'),
    checkForUpdates: () => invoke<void>('check_for_updates'),
    downloadUpdate: () => invoke<void>('download_update'),
    openReleasesPage: () => invoke<void>('open_releases_page'),
    onImportProgress: (listener: (progress: ImportProgress) => void) =>
      subscribe<ImportProgress>('songs:import-progress', listener),
    onImportStage: (listener: (stage: string) => void) => subscribe<string>('songs:import-stage', listener),
    onModelDownloadProgress: (listener: (percent: number) => void) =>
      subscribe<number>('model:download-progress', listener),
    onUpdaterState: (listener: (state: UpdaterState) => void) => subscribe<UpdaterState>('updater:state', listener),
    getSystemRam: () => invoke<number>('get_system_ram'),
    getStorageEstimate: () => invoke<{ usage: number; quota: number }>('get_storage_estimate'),
  }
}
