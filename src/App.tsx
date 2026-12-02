import { useCallback, useEffect, useMemo, useRef, useState, memo } from 'react'
import { Download, Headphones, Music, Repeat2, SlidersVertical, VolumeX } from 'lucide-react'
import { useShallow } from 'zustand/react/shallow'
import { AudioEngine } from './audio/AudioEngine'
import { SkeletonLoader } from './components/daw/SkeletonLoader'
import { TrackLane } from './components/daw/TrackLane'
import { Sidebar } from './components/layout/Sidebar'
import { LibraryManager } from './components/library/LibraryManager'
import { TitleBar } from './components/layout/TitleBar'
import { TransportBar } from './components/layout/TransportBar'
import { ErrorBoundary } from './components/ui/ErrorBoundary'
import { encodeWav } from './components/stemsplitter/audio/wav'
import { createCoverArt } from './components/stemsplitter/audio/cover'
import { decodeAudio } from './components/stemsplitter/audio/decode'
import { encodeMp3 } from './components/stemsplitter/audio/mp3'
import { useTranslation } from './i18n'
import { useSettingsStore } from './store/useSettingsStore'
import { useTransportStore } from './store/useTransportStore'
import { loadPracticeState, savePracticeState, deletePracticeState, renamePracticeState } from './store/practice'
import { useLibraryStore, LibraryQuotaError } from './store/useLibraryStore'
import { useSyncStore } from './store/useSyncStore'
import { parseSongName, songDisplayName, songFolderName, songNameFromSource } from './utils/songName'
import appIcon from './assets/app_512.png'
import type { Song, TrackState } from './types/audio'
import type { ModelStatus } from './types/platform'
import type { StemName, StereoAudio } from './components/stemsplitter/types'
import {
  RenameDialog, ConfirmDialog, DuplicateDialog, ImportDialog, SettingsDialog,
  ConflictDialog, AboutDialog, RamWarningDialog, ModelDownloadDialog, ExportPopup,
} from './components/dialogs'
import type { YouTubeUrlError } from './utils/youtubeUrl'

interface ConfirmData {
  title: string
  body: string
  confirmLabel?: string
  action: () => Promise<void>
}

type StorageEstimate = { usage: number; quota: number }

/** Browser quota is unavailable for some origins; fall back to the native estimate. */
async function estimateStorage(): Promise<StorageEstimate | undefined> {
  try {
    const browser = await navigator.storage?.estimate?.()
    if (browser?.quota) return { usage: browser.usage ?? 0, quota: browser.quota }
  } catch {
    // Try the native estimate below.
  }
  try {
    const native = await window.api?.getStorageEstimate?.()
    if (native?.quota) return native
  } catch {
    // Keep the previous value; the settings UI tolerates undefined.
  }
  return undefined
}

/** Validation failures reject with `{ code, message }`; other failures use strings or Error objects. */
function errorMessage(reason: unknown, fallback: string): string {
  if (reason instanceof Error && reason.message) return reason.message
  if (typeof reason === 'string' && reason) return reason
  if (reason && typeof reason === 'object' && 'message' in reason) {
    const message = (reason as { message?: unknown }).message
    if (typeof message === 'string' && message) return message
  }
  return fallback
}

function youtubeUrlValidationError(reason: unknown): YouTubeUrlError | undefined {
  if (!reason || typeof reason !== 'object' || !('code' in reason)) return
  const code = (reason as { code?: unknown }).code
  if (code === 'invalidYouTubeUrl' || code === 'notYouTubeUrl' || code === 'unsupportedYouTubePlaylist') return code
}

interface DialogsOverlayProps {
  renamingSong: Song | undefined
  renameArtist: string
  renameTitle: string
  setRenameArtist: (v: string) => void
  setRenameTitle: (v: string) => void
  setRenamingSong: (v: Song | undefined) => void
  renameSong: () => Promise<void>
  confirmDialog: ConfirmData | undefined
  setConfirmDialog: (v: ConfirmData | undefined) => void
  duplicateSong: { name: string; display: string } | undefined
  setDuplicateSong: (v: { name: string; display: string } | undefined) => void
  resolveDuplicate: (decision: 'replace' | 'keep' | undefined) => void
  conflictName: string | undefined
  setConflictName: (v: string | undefined) => void
  importSourceOpen: boolean
  youTubeUrl: string
  youTubeUrlError: YouTubeUrlError | undefined
  importing: boolean
  setYouTubeUrl: (v: string) => void
  setYouTubeUrlError: (v: YouTubeUrlError | undefined) => void
  importLocalFile: () => void
  importYouTubeAudio: () => void
  setImportSourceOpen: (v: boolean) => void
  settingsOpen: boolean
  storage: { usage: number; quota: number } | undefined
  theme: ThemeId
  setTheme: (v: ThemeId) => void
  connectDrive: () => void
  setSettingsOpen: (v: boolean) => void
  aboutOpen: boolean
  setAboutOpen: (v: boolean) => void
  ramWarning: boolean
  ramGb: number | undefined
  setRamWarning: (v: boolean) => void
  modelDownload: ModelStatus | undefined
  modelDownloadProgress: number | undefined
  resolveModelDownload: (approved: boolean) => void
  approveModelDownload: () => void
  exportOpen: boolean
  setExportOpen: (v: boolean) => void
  handleExportMix: () => void
  handleExportStems: () => void
}

const DialogsOverlay = memo(function DialogsOverlay({
  renamingSong, renameArtist, renameTitle, setRenameArtist, setRenameTitle, setRenamingSong, renameSong,
  confirmDialog, setConfirmDialog,
  duplicateSong, setDuplicateSong, resolveDuplicate,
  conflictName, setConflictName,
  importSourceOpen, youTubeUrl, youTubeUrlError, importing, setYouTubeUrl, setYouTubeUrlError, importLocalFile, importYouTubeAudio, setImportSourceOpen,
  settingsOpen, storage, theme, setTheme, connectDrive, setSettingsOpen,
  aboutOpen, setAboutOpen,
  ramWarning, ramGb, setRamWarning,
  modelDownload, modelDownloadProgress, resolveModelDownload, approveModelDownload,
  exportOpen, setExportOpen, handleExportMix, handleExportStems,
}: DialogsOverlayProps) {
  return (
    <>
      {exportOpen && (
        <ExportPopup onExportMix={handleExportMix} onExportStems={handleExportStems} onClose={() => setExportOpen(false)} />
      )}
      {renamingSong && (
        <RenameDialog
          artist={renameArtist}
          title={renameTitle}
          onArtistChange={setRenameArtist}
          onTitleChange={setRenameTitle}
          onSave={() => { void renameSong() }}
          onCancel={() => setRenamingSong(undefined)}
        />
      )}
      {duplicateSong && (
        <DuplicateDialog
          displayName={duplicateSong.display}
          onCancel={() => resolveDuplicate(undefined)}
          onReplace={() => resolveDuplicate('replace')}
          onKeepBoth={() => resolveDuplicate('keep')}
        />
      )}
      {conflictName && (
        <ConflictDialog
          songName={conflictName}
          onResolve={() => setConflictName(undefined)}
          onCancel={() => setConflictName(undefined)}
        />
      )}
      {importSourceOpen && (
        <ImportDialog
          youTubeUrl={youTubeUrl}
          onYouTubeUrlChange={setYouTubeUrl}
          youTubeUrlError={youTubeUrlError}
          onYouTubeUrlErrorChange={setYouTubeUrlError}
          youTubePreparing={importing}
          onImportLocal={importLocalFile}
          onImportYouTube={importYouTubeAudio}
          onCancel={() => {
            if (!importing) setImportSourceOpen(false)
          }}
        />
      )}
      {settingsOpen && (
        <SettingsDialog
          storage={storage}
          theme={theme}
          onThemeChange={(id) => setTheme(id as ThemeId)}
          onConnectDrive={connectDrive}
          onClose={() => setSettingsOpen(false)}
        />
      )}
      {aboutOpen && (
        <AboutDialog onClose={() => setAboutOpen(false)} />
      )}
      {ramWarning && (
        <RamWarningDialog ramGb={ramGb} onClose={() => setRamWarning(false)} />
      )}
      {modelDownload && (
        <ModelDownloadDialog
          status={modelDownload}
          progress={modelDownloadProgress}
          onConfirm={approveModelDownload}
          onCancel={() => resolveModelDownload(false)}
        />
      )}
      {confirmDialog && (
        <ConfirmDialog
          title={confirmDialog.title}
          body={confirmDialog.body}
          confirmLabel={confirmDialog.confirmLabel}
          onConfirm={() => { const dialog = confirmDialog; setConfirmDialog(undefined); void dialog.action() }}
          onCancel={() => setConfirmDialog(undefined)}
        />
      )}
    </>
  )
})

const THEMES = [
  { id: 'midnight', label: 'Midnight', swatch: '#a9a0ff' },
  { id: 'adwaita', label: 'Adwaita Dark', swatch: '#3584e4' },
  { id: 'ocean', label: 'Ocean', swatch: '#55b2ff' },
  { id: 'ember', label: 'Ember', swatch: '#ff9e64' },
  { id: 'aurora', label: 'Aurora', swatch: '#4fd88f' },
  { id: 'orchid', label: 'Orchid', swatch: '#f386d8' },
] as const

type ThemeId = (typeof THEMES)[number]['id']

const THEME_STORAGE_KEY = 'ramses-studio-theme'

const loadStoredTheme = (): ThemeId => {
  const stored = localStorage.getItem(THEME_STORAGE_KEY)
  return THEMES.some((theme) => theme.id === stored) ? (stored as ThemeId) : 'midnight'
}

export default function App() {
  // Lazy initializer: `new AudioEngine()` in a ref would construct on every render.
  const [engine] = useState(() => new AudioEngine())
  const t = useTranslation()
  const appShellRef = useRef<HTMLDivElement>(null)
  const importDroppedFileRef = useRef<(file: File) => void>(() => {})

  useEffect(() => {
    if (typeof window.api?.getWindowButtonLayout !== 'function') return
    window.api.getWindowButtonLayout().then((layout) => {
      if (appShellRef.current) {
        appShellRef.current.classList.toggle('buttons-left', layout.left.length > 0)
      }
    })
  }, [])

  // Select only what App uses so unrelated store updates don't re-render the shell.
  // `useShallow` keeps the returned object (and the callbacks depending on it) stable.
  const library = useLibraryStore(useShallow((store) => ({
    songs: store.songs,
    loading: store.loading,
    unavailable: store.unavailable,
    hydrate: store.hydrate,
    getStemBuffer: store.getStemBuffer,
    touchSong: store.touchSong,
    hasName: store.hasName,
    uniqueName: store.uniqueName,
    deleteSong: store.deleteSong,
    persistSeparation: store.persistSeparation,
    renameSongName: store.renameSongName,
    deleteStem: store.deleteStem,
  })))
  const [activeSong, setActiveSong] = useState<string>()
  const [tracks, setTracks] = useState<TrackState[]>([])
  const [loadingSong, setLoadingSong] = useState<string>()
  /** On-demand Drive download in progress ({ name, percent }), if any. */
  const [downloading, setDownloading] = useState<{ name: string; percent: number }>()
  const [dragOver, setDragOver] = useState(false)
  const [storage, setStorage] = useState<{ usage: number; quota: number }>()
  const [error, setError] = useState<string>()
  const [loopRange, setLoopRange] = useState<[number, number]>()
  const [looping, setLooping] = useState(false)
  const [importing, setImporting] = useState(false)
  const [cancelling, setCancelling] = useState(false)
  const [importProgress, setImportProgress] = useState<number>()
  const [importStage, setImportStage] = useState<string>()
  const importAbortRef = useRef<AbortController | null>(null)
  const [importSourceOpen, setImportSourceOpen] = useState(false)
  const [youTubeUrl, setYouTubeUrl] = useState('')
  const [youTubeUrlError, setYouTubeUrlError] = useState<YouTubeUrlError>()
  const [renamingSong, setRenamingSong] = useState<Song>()
  const [renameArtist, setRenameArtist] = useState('')
  const [renameTitle, setRenameTitle] = useState('')
  const [confirmDialog, setConfirmDialog] = useState<ConfirmData>()
  const [draggedTrackId, setDraggedTrackId] = useState<string>()
  const draggedTrackIdRef = useRef<string>()
  const [trackDropTarget, setTrackDropTarget] = useState<{ trackId: string; after: boolean }>()
  const [trackMoveAnnouncement, setTrackMoveAnnouncement] = useState('')
  const [duplicateSong, setDuplicateSong] = useState<{ name: string; display: string }>()
  const [conflictName, setConflictName] = useState<string | undefined>()
  const duplicateResolveRef = useRef<((decision: 'replace' | 'keep' | undefined) => void) | null>(null)
  const resolveDuplicate = useCallback((decision: 'replace' | 'keep' | undefined) => {
    setDuplicateSong(undefined)
    duplicateResolveRef.current?.(decision)
    duplicateResolveRef.current = null
  }, [])
  const [exportingMix, setExportingMix] = useState(false)
  const [exportingStems, setExportingStems] = useState(false)
  const [exportOpen, setExportOpen] = useState(false)
  const [notice, setNotice] = useState<string>()
  const [settingsOpen, setSettingsOpen] = useState(false)
  const [aboutOpen, setAboutOpen] = useState(false)
  const [ramWarning, setRamWarning] = useState(false)
  const [ramGb, setRamGb] = useState<number>()
  const [modelDownload, setModelDownload] = useState<ModelStatus>()
  /** 0..1 while the approved model download streams, undefined before consent. */
  const [modelDownloadProgress, setModelDownloadProgress] = useState<number>()
  const modelDownloadResolveRef = useRef<((approved: boolean) => void) | null>(null)
  const resolveModelDownload = useCallback((approved: boolean) => {
    if (!approved) setModelDownload(undefined)
    modelDownloadResolveRef.current?.(approved)
    modelDownloadResolveRef.current = null
  }, [])
  const approveModelDownload = useCallback(() => {
    // Keep the consent popup open so it can host the download progress bar.
    setModelDownloadProgress(0)
    modelDownloadResolveRef.current?.(true)
    modelDownloadResolveRef.current = null
  }, [])
  const [ramChecked, setRamChecked] = useState(false)
  const modelSetupRef = useRef<Promise<boolean> | null>(null)
  const startupModelCheckRef = useRef(false)

  /** Check, ask for consent and download once; shared by startup and imports. */
  const ensureModelAvailable = useCallback(async (): Promise<boolean> => {
    // If startup and an import overlap, join the same prompt instead of opening two.
    if (modelSetupRef.current) return modelSetupRef.current
    const setup = (async () => {
      const status = await window.api.modelStatus()
      if (status.installed) return true
      setModelDownload(status)
      const approved = await new Promise<boolean>((resolve) => { modelDownloadResolveRef.current = resolve })
      if (!approved) return false
      try {
        await window.api.downloadModel()
        return true
      } catch (reason) {
        // A cancelled import already reported its own outcome; don't double-report.
        if (importAbortRef.current?.signal.aborted) return false
        setError(t('modelDownloadFailed', { message: errorMessage(reason, t('unknownImportError')) }))
        return false
      } finally {
        setModelDownload(undefined)
        setModelDownloadProgress(undefined)
      }
    })()
    modelSetupRef.current = setup
    try {
      return await setup
    } finally {
      modelSetupRef.current = null
    }
  }, [t])
  const [libraryManageView, setLibraryManageView] = useState(false)
  const [theme, setTheme] = useState<ThemeId>(loadStoredTheme)

  const remoteCount = useMemo(() => library.songs.filter((song) => song.remoteOnly).length, [library.songs])
  const setTransport = useTransportStore((store) => store.setTransport)
  const sync = useSyncStore(useShallow((store) => ({
    connected: store.connected,
    syncing: store.syncing,
    error: store.error,
    pendingChanges: store.pendingChanges,
    syncedNames: store.syncedNames,
    conflicts: store.conflicts,
    connect: store.connect,
    backupSong: store.backupSong,
    removeBackup: store.removeBackup,
    downloadSong: store.downloadSong,
    downloadAllSongs: store.downloadAllSongs,
    freeUpSpace: store.freeUpSpace,
    renameRemoteSong: store.renameRemoteSong,
  })))
  const connectDrive = useCallback(() => {
    setSettingsOpen(true)
    void sync.connect()
  }, [sync])

  useEffect(() => {
    document.documentElement.dataset.theme = theme
    localStorage.setItem(THEME_STORAGE_KEY, theme)
  }, [theme])

  useEffect(() => {
    // The library lives in IndexedDB and hydrates regardless of the native
    // bridge; only import/separation features depend on the bridge.
    void library.hydrate().then(() => useSyncStore.getState().init())
    // Ask Chromium to make storage durable so eviction pressure never drops songs.
    void navigator.storage?.persist?.()
    void estimateStorage().then((estimate) => {
      if (estimate) setStorage(estimate)
    })
    const forceRamWarning = import.meta.env.VITE_FORCE_RAM_WARNING === 'true'
    if (forceRamWarning) {
      setRamGb(6)
      setRamWarning(true)
    }
    if (!window.api) {
      setError(t('bridgeError'))
      return
    }
    // Check system RAM and warn if below 7 GB
    const RAM_MIN_BYTES = 7 * 1024 * 1024 * 1024
    void window.api.getSystemRam().then((totalBytes: number) => {
      if (!forceRamWarning && totalBytes < RAM_MIN_BYTES) {
        const gb = Math.round(totalBytes / (1024 * 1024 * 1024))
        setRamGb(gb)
        setRamWarning(true)
      }
    }).catch(() => {
      // Non-native environments skip the check silently
    }).finally(() => setRamChecked(true))
    const unsubscribe = window.api.onImportProgress(({ progress }) => {
      setImportProgress(progress)
      setImportStage(undefined)
    })
    const unsubscribeImportStage = window.api.onImportStage(setImportStage)
    const unsubscribeModelProgress = window.api.onModelDownloadProgress((percent) => {
      setModelDownloadProgress(Math.min(100, Math.max(0, percent)) / 100)
    })
    return () => {
      unsubscribe()
      unsubscribeImportStage()
      unsubscribeModelProgress()
      engine.destroy()
    }
  }, [engine])
  useEffect(() => {
    // Offer the model download on launch, but after the low-RAM warning so
    // the two dialogs never stack. A ref keeps this to one check per mount.
    if (!window.api || !ramChecked || ramWarning || startupModelCheckRef.current) return
    startupModelCheckRef.current = true
    void ensureModelAvailable().catch(() => undefined)
  }, [ensureModelAvailable, ramChecked, ramWarning])
  useEffect(() => {
    let frame = 0
    let lastTime = -1
    let lastPlaying: boolean | null = null
    const update = () => {
      const position = engine.position
      const isPlaying = engine.isPlaying
      if (position !== lastTime || isPlaying !== lastPlaying) {
        lastTime = position
        lastPlaying = isPlaying
        setTransport({ currentTime: position, isPlaying })
      }
      frame = requestAnimationFrame(update)
    }
    frame = requestAnimationFrame(update)
    return () => cancelAnimationFrame(frame)
  }, [setTransport])
  // Persist mixer/loop state per song so practicing survives restarts.
  useEffect(() => {
    if (!activeSong || !tracks.length) return
    const timer = window.setTimeout(() => {
      void savePracticeState(activeSong, {
        tracks: Object.fromEntries(tracks.map((track) => [track.name, { volume: track.volume, pan: track.pan, muted: track.muted, soloed: track.soloed }])),
        ...(loopRange ? { loopRange } : {}),
        looping,
      })
    }, 400)
    return () => window.clearTimeout(timer)
  }, [activeSong, tracks, loopRange, looping])

  // Scroll idle: fade out scrollbar after 2s of no scrolling
  useEffect(() => {
    const SCROLL_IDLE_MS = 2000
    const containers = document.querySelectorAll('.song-list, .tracks, .library-manager-grid')
    let timer: ReturnType<typeof setTimeout>
    const onScroll = () => {
      containers.forEach((c) => c.classList.remove('idle'))
      clearTimeout(timer)
      timer = setTimeout(() => {
        containers.forEach((c) => c.classList.add('idle'))
      }, SCROLL_IDLE_MS)
    }
    containers.forEach((c) => {
      c.addEventListener('scroll', onScroll, { passive: true })
      // Start idle so scrollbar fades on first load
      c.classList.add('idle')
    })
    // Kick the timer on mount
    onScroll()
    return () => {
      clearTimeout(timer)
      containers.forEach((c) => c.removeEventListener('scroll', onScroll))
    }
  }, [])

  // Scroll reveal: track lanes fade in as they enter the viewport
  useEffect(() => {
    const observer = new IntersectionObserver(
      (entries) => {
        entries.forEach((entry) => {
          if (entry.isIntersecting) {
            entry.target.classList.add('revealed')
            observer.unobserve(entry.target)
          }
        })
      },
      { root: document.querySelector('.tracks'), threshold: 0.1 }
    )
    const lanes = document.querySelectorAll('.track-lane')
    lanes.forEach((lane) => {
      lane.classList.add('scroll-reveal')
      observer.observe(lane)
    })
    return () => observer.disconnect()
  }, [tracks])

  // Drag & drop audio files onto the window to import them.
  useEffect(() => {
    let dragCounter = 0
    const onDragEnter = (event: DragEvent) => {
      if (event.dataTransfer?.types?.includes('Files')) {
        dragCounter += 1
        setDragOver(true)
      }
    }
    const onDragLeave = (event: DragEvent) => {
      if (event.dataTransfer?.types?.includes('Files')) {
        dragCounter = Math.max(0, dragCounter - 1)
        if (dragCounter === 0) setDragOver(false)
      }
    }
    const onDragOver = (event: DragEvent) => {
      if (event.dataTransfer?.types?.includes('Files')) {
        event.preventDefault()
        if (event.dataTransfer) event.dataTransfer.dropEffect = 'copy'
      }
    }
    const onDrop = (event: DragEvent) => {
      if (!event.dataTransfer?.files?.length) return
      event.preventDefault()
      dragCounter = 0
      setDragOver(false)
      const file = event.dataTransfer.files[0]
      if (file) importDroppedFileRef.current(file)
    }
    window.addEventListener('dragenter', onDragEnter)
    window.addEventListener('dragleave', onDragLeave)
    window.addEventListener('dragover', onDragOver)
    window.addEventListener('drop', onDrop)
    return () => {
      window.removeEventListener('dragenter', onDragEnter)
      window.removeEventListener('dragleave', onDragLeave)
      window.removeEventListener('dragover', onDragOver)
      window.removeEventListener('drop', onDrop)
    }
  }, [])

  // Paste a YouTube URL to open the import dialog pre-filled.
  useEffect(() => {
    const onPaste = (event: ClipboardEvent) => {
      if (importing) return
      // When the URL input itself is focused, let the browser perform the
      // normal paste; handling it here as well would duplicate the text.
      const target = event.target as HTMLElement | null
      if (target?.closest('input, textarea, [contenteditable="true"]')) return
      const text = event.clipboardData?.getData('text')?.trim()
      if (text && /youtu\.?be/i.test(text)) {
        setYouTubeUrl(text)
        setImportSourceOpen(true)
      }
    }
    window.addEventListener('paste', onPaste)
    return () => window.removeEventListener('paste', onPaste)
  }, [importing])

  // Refresh the storage estimate while Settings is open.
  useEffect(() => {
    if (!settingsOpen) return
    void estimateStorage().then((estimate) => {
      if (estimate) setStorage(estimate)
    })
  }, [settingsOpen])

  // Surface the first unresolved sync conflict as a dialog.
  useEffect(() => {
    if (sync.conflicts.length && !conflictName) setConflictName(sync.conflicts[0])
  }, [sync.conflicts, conflictName])



  const selectSong = useCallback(async (song: Song) => {
    setLibraryManageView(false)
    engine.stop()
    setLoadingSong(song.name)
    setTracks([])
    setTransport({ currentTime: 0, duration: 0, isPlaying: false })
    setError(undefined)
    setNotice(undefined)
    try {
      let target = song
      if (song.remoteOnly) {
        // On-demand download: the song only exists on Drive until now.
        if (!useSyncStore.getState().connected) throw new Error(t('driveSongOffline'))
        setDownloading({ name: song.name, percent: 0 })
        await useSyncStore.getState().downloadSong(song.name, (percent) => setDownloading({ name: song.name, percent }))
        target = useLibraryStore.getState().songs.find((item) => item.name === song.name) ?? song
      }
      let loaded = await Promise.all(target.stems.map(async (stemName) => {
        const readStem = () => library.getStemBuffer(target.name, stemName)
        return {
          id: stemName,
          name: stemName,
          // Transfer the bytes straight to the decode worker; only if that fails
          // do we read the blob from IndexedDB a second time for the fallback.
          buffer: await engine.decode(await readStem(), readStem),
          volume: 0.85,
          pan: 0,
          muted: false,
          soloed: false,
        }
      }))
      // Restore the mixer/loop state the user left this song with.
      const savedPractice = await loadPracticeState(target.name)
      if (savedPractice) {
        loaded = loaded.map((track) => ({ ...track, ...(savedPractice.tracks[track.name] ?? {}) }))
      }
      engine.load(loaded)
      // The master GainNode defaults to 1.0; resync it with the transport value so the
      // slider, playback and renderMix (export) all agree before the user ever drags it.
      engine.setMasterVolume(useTransportStore.getState().masterVolume)
      engine.setLoopRange()
      setTracks(loaded)
      setActiveSong(target.name)
      const restoredLoop = savedPractice?.loopRange
      setLoopRange(restoredLoop)
      setLooping(Boolean(savedPractice?.looping))
      if (restoredLoop) engine.setLoopRange({ start: restoredLoop[0], end: restoredLoop[1] })
      setTransport({ currentTime: 0, duration: engine.duration, isPlaying: false })
      await library.touchSong(target.name, { duration: engine.duration })
    } catch (reason) {
      const message = errorMessage(reason, t('unknownAudioLoadingError'))
      setError(t('loadSongFailed', { name: song.name, message }))
    } finally {
      setLoadingSong(undefined)
      setDownloading(undefined)
    }
  }, [engine, library, setTransport, t])

  const seek = useCallback((time: number) => {
    engine.seek(time)
    setTransport({ currentTime: engine.position })
  }, [engine, setTransport])

  const updateLoopRange = useCallback((range: [number, number]) => {
    const validRange = range[1] - range[0] >= 0.05 ? range : undefined
    setLoopRange(validRange)
  }, [])

  const startLoopRange = useCallback((range: [number, number]) => {
    engine.setLoopRange({ start: range[0], end: range[1] })
    engine.seek(range[0])
    if (!engine.isPlaying) engine.play()
    setLoopRange(range)
    setLooping(true)
    setTransport({ currentTime: range[0], isPlaying: true })
  }, [engine, setTransport])

  const toggleLoop = useCallback(() => {
    if (!loopRange) return
    const nextLooping = !looping
    setLooping(nextLooping)
    engine.setLoopRange(nextLooping ? { start: loopRange[0], end: loopRange[1] } : undefined)
  }, [loopRange, looping, engine])

  const clearLoopRange = useCallback(() => {
    engine.setLoopRange()
    setLoopRange(undefined)
    setLooping(false)
  }, [engine])

  const togglePlayback = useCallback(() => {
    engine.isPlaying ? engine.pause() : engine.play()
    setTransport({ isPlaying: engine.isPlaying })
  }, [engine, setTransport])

  const stopPlayback = useCallback(() => {
    engine.stop()
    setTransport({ currentTime: 0, isPlaying: false })
  }, [engine, setTransport])

  const setMasterVolume = useCallback((masterVolume: number) => {
    engine.setMasterVolume(masterVolume)
    setTransport({ masterVolume })
  }, [engine, setTransport])

  const importSong = useCallback(async (
    prepareImport: () => Promise<{ sourceName: string; thumbnailPath?: string } | null>,
    onPrepared?: () => void,
    onPrepareError?: (reason: unknown) => boolean,
  ) => {
    const controller = new AbortController()
    importAbortRef.current = controller
    let jobId: string | undefined
    setImporting(true)
    setImportProgress(0)
    setImportStage(undefined)
    setError(undefined)
    try {
      let prepared: { sourceName: string; thumbnailPath?: string } | null
      try {
        prepared = await prepareImport()
      } catch (reason) {
        if (onPrepareError?.(reason)) return
        throw reason
      }
      if (!prepared || controller.signal.aborted) return
      onPrepared?.()
      // Re-importing an existing song gets a prompt: replace the old copy or keep both,
      // so a double import never silently creates surprise duplicates.
      let name = songNameFromSource(prepared.sourceName)
      if (library.hasName(name)) {
        setDuplicateSong({ name, display: songDisplayName(name) })
        const decision = await new Promise<'replace' | 'keep' | undefined>((resolve) => { duplicateResolveRef.current = resolve })
        if (!decision || controller.signal.aborted) return
        if (decision === 'replace') await library.deleteSong(name)
        else name = library.uniqueName(name)
      }
      // The popup normally appears at startup; re-check here in case the model
      // was removed or the startup prompt was declined before importing.
      if (!await ensureModelAvailable() || controller.signal.aborted) return
      setImportStage(t('decodingAudio'))
      const buffer = await window.api.readFileBuffer(prepared.sourceName)
      const audio = await decodeAudio(buffer, controller.signal)
      if (controller.signal.aborted) return
      const separated = await window.api.separateStems(audio)
      jobId = separated.jobId
      if (controller.signal.aborted) return

      setImportStage(t('encodingStems'))
      const currentJobId = separated.jobId
      const encodedEntries = await Promise.all(separated.stems.map(async (stemName) => {
        const wav = await window.api.takeStem(currentJobId, stemName)
        const mp3 = await encodeMp3(wav, controller.signal)
        return [stemName, mp3] as const
      }))
      const stems = Object.fromEntries(encodedEntries) as Record<StemName, Uint8Array>
      if (controller.signal.aborted) return

      let cover: Uint8Array | null = null
      try {
        // Prefer the downloaded YouTube thumbnail, then fall back to embedded media art.
        if (prepared.thumbnailPath) {
          const thumbnail = await window.api.readFileBuffer(prepared.thumbnailPath)
          cover = await createCoverArt(thumbnail, controller.signal)
        }
        if (!cover) cover = await createCoverArt(buffer, controller.signal)
      } catch {
        cover = null
      }
      if (controller.signal.aborted) return

      const song = await library.persistSeparation(name, stems, cover)
      await selectSong(song)
      // Push the new song to Drive in the background once connected.
      useSyncStore.getState().scheduleSync()
    } catch (reason) {
      if (controller.signal.aborted || (reason instanceof Error && reason.name === 'AbortError')) return
      if (reason instanceof LibraryQuotaError) {
        setError(t('storageFull'))
        return
      }
      const message = errorMessage(reason, t('unknownImportError'))
      setError(t('importFailed', { message }))
    } finally {
      if (jobId) void window.api.discardStems(jobId).catch(() => undefined)
      importAbortRef.current = null
      setImporting(false)
      setImportProgress(undefined)
      setImportStage(undefined)
      setCancelling(false)
    }
  }, [library, selectSong, t, ensureModelAvailable])

  const abortImport = useCallback(() => {
    if (cancelling) return
    setCancelling(true)
    importAbortRef.current?.abort()
    // If the consent dialog is open, dismiss it so importSong's await settles.
    resolveModelDownload(false)
    void window.api.cancelImport?.()
  }, [cancelling, resolveModelDownload])

  const cancelImport = useCallback(() => {
    if (!importing || cancelling) return
    setConfirmDialog({
      title: t('cancelImportTitle'),
      body: t('cancelImportBody'),
      confirmLabel: t('cancelImportConfirm'),
      action: async () => abortImport(),
    })
  }, [abortImport, cancelling, importing, t])

  const importLocalFile = () => {
    setYouTubeUrlError(undefined)
    setImportSourceOpen(false)
    void importSong(() => window.api.prepareImport())
  }

  const importYouTubeAudio = () => {
    if (importAbortRef.current) return
    const url = youTubeUrl.trim()
    if (!url) return
    setYouTubeUrlError(undefined)
    void importSong(
      () => window.api.prepareYouTubeImport(url),
      () => setImportSourceOpen(false),
      (reason) => {
        const validationError = youtubeUrlValidationError(reason)
        if (validationError) {
          setYouTubeUrlError(validationError)
          return true
        }
        setImportSourceOpen(false)
        return false
      },
    )
  }

  const downloadAllRemote = useCallback(() => {
    if (!sync.connected) {
      setError(t('driveSongOffline'))
      return
    }
    setDownloading({ name: '', percent: 0 })
    void sync.downloadAllSongs((name, percent) => setDownloading({ name, percent }))
      .then(() => setDownloading(undefined))
      .catch((reason) => {
        const message = errorMessage(reason, String(reason))
        setError(t('loadSongFailed', { name: 'Google Drive', message }))
        setDownloading(undefined)
      })
  }, [sync, t])

  const importDroppedFile = useCallback(async (file: File) => {
    try {
      const staged = await window.api.stageFileBuffer(file.name, new Uint8Array(await file.arrayBuffer()))
      await importSong(async () => ({ sourceName: staged }))
    } catch (reason) {
      const message = errorMessage(reason, t('unknownImportError'))
      setError(t('importFailed', { message }))
    }
  }, [importSong, t])

  useEffect(() => {
    importDroppedFileRef.current = importDroppedFile
  }, [importDroppedFile])

  const openRenameDialog = useCallback((song: Song) => {
    const parts = parseSongName(song.name)
    setRenamingSong(song)
    setRenameArtist(parts.artist ?? '')
    setRenameTitle(parts.title)
  }, [])

  const openImportSource = useCallback(() => {
    setYouTubeUrlError(undefined)
    setImportSourceOpen(true)
  }, [])

  const openSettings = useCallback(() => setSettingsOpen(true), [])

  const openAbout = useCallback(() => setAboutOpen(true), [])

  const renameSong = useCallback(async () => {
    if (!renamingSong) return
    const newName = songFolderName(renameArtist, renameTitle)
    if (!newName || newName === renamingSong.name) {
      setRenamingSong(undefined)
      return
    }
    try {
      if (library.hasName(newName)) throw new Error('A song with that name already exists')
      if (renamingSong.remoteOnly) {
        // The remote backup must move with it; that needs a live connection.
        if (!sync.connected) throw new Error(t('renameNeedsDrive'))
        await sync.renameRemoteSong(renamingSong.name, newName)
      } else {
        await library.renameSongName(renamingSong.name, newName)
      }
      await renamePracticeState(renamingSong.name, newName)
      if (activeSong === renamingSong.name) setActiveSong(newName)
      setRenamingSong(undefined)
    } catch (reason) {
      const message = errorMessage(reason, t('unknownRenameError'))
      setError(t('renameFailed', { name: renamingSong.name, message }))
    }
  }, [activeSong, library, renameArtist, renameTitle, renamingSong, sync, t])

  const deleteSong = useCallback((song: Song) => {
    setConfirmDialog({
      title: t('deleteSongTitle'),
      body: t('deleteSongBody', { name: songDisplayName(song.name) }),
      action: async () => {
        try {
          await library.deleteSong(song.name)
          void deletePracticeState(song.name)
          if (activeSong === song.name) {
            engine.stop()
            engine.setLoopRange()
            setActiveSong(undefined)
            setTracks([])
            setLoopRange(undefined)
            setLooping(false)
            setTransport({ currentTime: 0, duration: 0, isPlaying: false })
          }
        } catch (reason) {
          const message = errorMessage(reason, t('unknownDeletionError'))
          setError(t('deleteSongFailed', { name: song.name, message }))
        }
      },
    })
  }, [activeSong, engine, library, setTransport, t])

  const bulkDeleteSongs = useCallback((songsToDelete: Song[]) => {
    if (!songsToDelete.length) return
    setConfirmDialog({
      title: t('deleteSongTitle'),
      body: t('deleteSongsBody', { count: songsToDelete.length }),
      action: async () => {
        try {
          for (const song of songsToDelete) {
            await library.deleteSong(song.name)
            void deletePracticeState(song.name)
          }
          if (songsToDelete.some((s) => s.name === activeSong)) {
            engine.stop()
            engine.setLoopRange()
            setActiveSong(undefined)
            setTracks([])
            setLoopRange(undefined)
            setLooping(false)
            setTransport({ currentTime: 0, duration: 0, isPlaying: false })
          }
        } catch (reason) {
          const message = errorMessage(reason, t('unknownDeletionError'))
          setError(t('deleteSongFailed', { name: songsToDelete[0].name, message }))
        }
      },
    })
  }, [activeSong, engine, library, setTransport, t])

  const bulkSyncSongs = useCallback((songsToSync: Song[]) => {
    songsToSync.forEach((song) => {
      if (!song.remoteOnly && !sync.syncedNames.has(song.name)) void sync.backupSong(song.name)
    })
  }, [sync])

  const bulkDownloadSongs = useCallback((songsToDownload: Song[]) => {
    const remote = songsToDownload.filter((s) => s.remoteOnly)
    if (!remote.length) return
    if (!sync.connected) {
      setError(t('driveSongOffline'))
      return
    }
    setDownloading({ name: '', percent: 0 })
    void (async () => {
      try {
        for (const song of remote) {
          await sync.downloadSong(song.name, (percent) => setDownloading({ name: song.name, percent }))
        }
      } catch (reason) {
        const message = errorMessage(reason, String(reason))
        setError(t('loadSongFailed', { name: 'Google Drive', message }))
      } finally {
        setDownloading(undefined)
      }
    })()
  }, [sync, t])

  const bulkEvictSongs = useCallback((songsToEvict: Song[]) => {
    songsToEvict.forEach((song) => {
      if (!song.remoteOnly && sync.syncedNames.has(song.name)) void sync.freeUpSpace(song.name)
    })
  }, [sync])

  const deleteStem = useCallback((track: TrackState) => {
    if (!track || !activeSong) return
    const stemTitle = track.name.replace(/\.[^.]+$/, '')
    setConfirmDialog({
      title: t('deleteStemTitle'),
      body: t('deleteStemBody', { stem: stemTitle, song: songDisplayName(activeSong) }),
      action: async () => {
        try {
          await library.deleteStem(activeSong, track.name)
          engine.removeTrack(track.id)
          setTracks((items) => {
            const remaining = items.filter((item) => item.id !== track.id)
            if (!remaining.length) {
              engine.setLoopRange()
              setActiveSong(undefined)
              setLoopRange(undefined)
              setLooping(false)
              setTransport({ currentTime: 0, duration: 0, isPlaying: false })
            }
            return remaining
          })
        } catch (reason) {
          const message = errorMessage(reason, t('unknownStemDeletionError'))
          setError(t('deleteStemFailed', { stem: track.name, message }))
        }
      },
    })
  }, [activeSong, engine, library, setTransport, t])

  const exportMix = useCallback(async () => {
    if (!activeSong || !tracks.length || exportingMix) return
    setExportingMix(true)
    setError(undefined)
    setNotice(undefined)
    try {
      const mix = await engine.renderMix()
      if (!mix) return
      const wav = encodeWav(mix)
      const mp3 = await encodeMp3(wav)
      const savedPath = await window.api.exportMix(activeSong, mp3)
      if (savedPath) setNotice(t('mixExported', { path: savedPath }))
    } catch (reason) {
      const message = errorMessage(reason, t('unknownExportError'))
      setError(t('exportFailed', { message }))
    } finally {
      setExportingMix(false)
    }
  }, [activeSong, tracks, exportingMix, engine, t])

  const exportStems = useCallback(async () => {
    if (!activeSong || !tracks.length || exportingStems) return
    setExportingStems(true)
    setError(undefined)
    setNotice(undefined)
    try {
      const stems = await Promise.all(tracks.map(async (track) => ({
        name: track.name,
        data: new Uint8Array(await library.getStemBuffer(activeSong, track.name)),
      })))
      const savedPath = await window.api.exportStems(activeSong, stems)
      if (savedPath) setNotice(t('stemsExported', { path: savedPath }))
    } catch (reason) {
      const message = errorMessage(reason, t('unknownExportError'))
      setError(t('exportFailed', { message }))
    } finally {
      setExportingStems(false)
    }
  }, [activeSong, tracks, exportingStems, library, t])

  const handleExportMix = useCallback(() => { void exportMix() }, [exportMix])
  const handleExportStems = useCallback(() => { void exportStems() }, [exportStems])

  const updateTrack = useCallback((trackId: string, patch: Partial<Pick<TrackState, 'volume' | 'pan' | 'muted' | 'soloed'>>) => {
    engine.updateTrack(trackId, patch)
    setTracks((items) => items.map((item) => item.id === trackId ? { ...item, ...patch } : item))
  }, [engine])

  const startTrackDrag = useCallback((trackId: string) => {
    draggedTrackIdRef.current = trackId
    setTrackDropTarget(undefined)
    setDraggedTrackId(trackId)
  }, [])

  const endTrackDrag = useCallback(() => {
    draggedTrackIdRef.current = undefined
    setDraggedTrackId(undefined)
    setTrackDropTarget(undefined)
  }, [])

  const updateTrackDropTarget = useCallback((trackId: string, after: boolean) => {
    if (!draggedTrackId || draggedTrackId === trackId) {
      setTrackDropTarget(undefined)
      return
    }
    setTrackDropTarget((current) => current?.trackId === trackId && current.after === after ? current : { trackId, after })
  }, [draggedTrackId])

  const clearTrackDropTarget = useCallback((trackId: string) => {
    setTrackDropTarget((current) => current?.trackId === trackId ? undefined : current)
  }, [])

  const reorderTracks = useCallback((targetId: string, after: boolean) => {
    const sourceId = draggedTrackIdRef.current
    draggedTrackIdRef.current = undefined
    setDraggedTrackId(undefined)
    setTrackDropTarget(undefined)
    if (!sourceId || sourceId === targetId) return
    setTracks((items) => {
      const sourceIndex = items.findIndex((item) => item.id === sourceId)
      const targetIndex = items.findIndex((item) => item.id === targetId)
      if (sourceIndex < 0 || targetIndex < 0) return items
      const reordered = [...items]
      const [source] = reordered.splice(sourceIndex, 1)
      const insertionIndex = targetIndex + Number(after) - Number(sourceIndex < targetIndex)
      if (insertionIndex === sourceIndex) return items
      reordered.splice(insertionIndex, 0, source)
      return reordered
    })
  }, [])

  const moveTrackByKeyboard = useCallback((trackId: string, delta: -1 | 1) => {
    const sourceIndex = tracks.findIndex((item) => item.id === trackId)
    const targetIndex = sourceIndex + delta
    if (sourceIndex < 0 || targetIndex < 0 || targetIndex >= tracks.length) return
    const reordered = [...tracks]
    const [source] = reordered.splice(sourceIndex, 1)
    reordered.splice(targetIndex, 0, source)
    setTracks(reordered)
    setTrackMoveAnnouncement(t('trackMoved', {
      name: source.name.replace(/\.[^.]+$/, ''),
      position: targetIndex + 1,
      total: tracks.length,
    }))
  }, [tracks, t])

  useEffect(() => {
    const dialogOpen = Boolean(renamingSong || confirmDialog || importSourceOpen || settingsOpen || aboutOpen || duplicateSong)
    const handleKeyDown = (event: KeyboardEvent) => {
      const onControl = event.target instanceof HTMLElement && Boolean(event.target.closest('input, textarea, select, button, a, [contenteditable="true"]'))

      if (event.key === 'Escape') {
        if (renamingSong) setRenamingSong(undefined)
        else if (confirmDialog) setConfirmDialog(undefined)
        else if (duplicateSong) resolveDuplicate(undefined)
        else if (settingsOpen) setSettingsOpen(false)
        else if (aboutOpen) setAboutOpen(false)
        else if (libraryManageView) setLibraryManageView(false)
        else if (draggedTrackId) endTrackDrag()
        return
      }
      if (dialogOpen || onControl) return

      if (event.code === 'Space') {
        event.preventDefault()
        togglePlayback()
      } else if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
        event.preventDefault()
        const delta = (event.key === 'ArrowLeft' ? -1 : 1) * (event.shiftKey ? 0.5 : 5)
        seek(Math.min(Math.max(engine.position + delta, 0), engine.duration))
      } else if ((event.ctrlKey || event.metaKey) && !event.altKey && !event.shiftKey && event.key.toLowerCase() === 'e') {
        event.preventDefault()
        void exportMix()
      } else if ((event.ctrlKey || event.metaKey) && !event.altKey && !event.shiftKey && event.key.toLowerCase() === 'o') {
        event.preventDefault()
        if (!importing) setImportSourceOpen(true)
      }
    }
    window.addEventListener('keydown', handleKeyDown)
    return () => window.removeEventListener('keydown', handleKeyDown)
  }, [renamingSong, confirmDialog, importSourceOpen, settingsOpen, aboutOpen, duplicateSong, draggedTrackId, importing, togglePlayback, seek, exportMix, engine, resolveDuplicate, endTrackDrag])

  return (
    <main ref={appShellRef} className="app-shell">
      <TitleBar onOpenSettings={openSettings} onOpenAbout={openAbout} drive={library.songs.length === 0 ? undefined : { connected: sync.connected, syncing: sync.syncing, error: sync.error, pendingChanges: sync.pendingChanges }} />
      <div className="app-content">
        <Sidebar songs={library.songs} activeSong={activeSong} loading={library.loading} importing={importing} cancelling={cancelling} importProgress={importProgress} importStage={importStage} syncedNames={sync.syncedNames} driveConnected={sync.connected} downloading={downloading} remoteCount={remoteCount} onDriveRemove={(song) => { void sync.removeBackup(song.name) }} onDriveSync={(song) => { void sync.backupSong(song.name) }} onEvict={(song) => { void sync.freeUpSpace(song.name) }} onDriveDownload={(song) => { void selectSong(song) }} onDownloadAll={downloadAllRemote} onSelect={selectSong} onImport={openImportSource} onCancelImport={cancelImport} onRename={openRenameDialog} onDelete={deleteSong} onBulkDelete={bulkDeleteSongs} onBulkSync={bulkSyncSongs} onBulkDownload={bulkDownloadSongs} onBulkEvict={bulkEvictSongs} libraryManagerOpen={libraryManageView} onToggleLibraryManager={() => { if (!libraryManageView) engine.pause(); setLibraryManageView(v => !v) }} />
        <ErrorBoundary>
        <div className="workspace">
        {library.songs.length === 0 && !library.loading ? (
          <div className="welcome">
            <img className="welcome-logo" src={appIcon} alt="Ramses Studio" />
            <h1>{t('welcomeTitle')}</h1>
            <p>{t('welcomeBody')}</p>
            <div className="welcome-features">
              <h3>{t('welcomeFeatureTitle')}</h3>
              <div className="welcome-feature-grid">
                <div className="welcome-feature-card">
                  <span className="welcome-feature-icon"><VolumeX size={18} /></span>
                  <span>{t('welcomeMuteStems')}</span>
                </div>
                <div className="welcome-feature-card">
                  <span className="welcome-feature-icon"><Repeat2 size={18} /></span>
                  <span>{t('welcomeLoopSection')}</span>
                </div>
                <div className="welcome-feature-card">
                  <span className="welcome-feature-icon"><SlidersVertical size={18} /></span>
                  <span>{t('welcomeAdjustVolume')}</span>
                </div>
                <div className="welcome-feature-card">
                  <span className="welcome-feature-icon"><Download size={18} /></span>
                  <span>{t('welcomeExportMix')}</span>
                </div>
              </div>
            </div>
          </div>
        ) : libraryManageView ? (
          <LibraryManager
            onClose={() => setLibraryManageView(false)}
            songs={library.songs}
            activeSong={activeSong}
            loading={library.loading}
            importing={importing}
            cancelling={cancelling}
            importProgress={importProgress}
            importStage={importStage}
            syncedNames={sync.syncedNames}
            driveConnected={sync.connected}
            downloading={downloading}
            remoteCount={remoteCount}
            onDriveRemove={(song) => { void sync.removeBackup(song.name) }}
            onDriveSync={(song) => { void sync.backupSong(song.name) }}
            onEvict={(song) => { void sync.freeUpSpace(song.name) }}
            onDriveDownload={(song) => { void selectSong(song) }}
            onDownloadAll={downloadAllRemote}
            onCancelImport={cancelImport}
            onRename={openRenameDialog}
            onDelete={deleteSong}
            onBulkDelete={bulkDeleteSongs}
            onBulkSync={bulkSyncSongs}
            onBulkDownload={bulkDownloadSongs}
            onBulkEvict={bulkEvictSongs}
          />
        ) : (
          <>
            <div className="timeline-header"><span>TRACK</span><span>{activeSong ? songDisplayName(activeSong) : t('selectSongHint')}</span></div>
            {(error || library.unavailable) && <div className="error-message" role="alert">{error ?? t('readingLibraryFailed', { message: library.unavailable ?? '' })}</div>}
            {notice && <div className="status-message" role="status">{notice}</div>}
            <div className="tracks">
              <div className="track-reorder-announcement" role="status" aria-live="polite" aria-atomic="true">{trackMoveAnnouncement}</div>
              {tracks.map((track, index) => (
                <TrackLane key={track.id} track={track} index={index}
                  onSeek={seek}
                  loopRange={loopRange}
                  onRangeChange={updateLoopRange}
                  onRangeCommit={startLoopRange}
                  onClearRange={clearLoopRange}
                  onRemove={deleteStem}
                  dragging={draggedTrackId === track.id}
                  trackDragActive={Boolean(draggedTrackId)}
                  dropPosition={trackDropTarget?.trackId === track.id ? (trackDropTarget.after ? 'after' : 'before') : undefined}
                  onDragStart={startTrackDrag}
                  onDragEnd={endTrackDrag}
                  onDragPosition={updateTrackDropTarget}
                  onDragLeave={clearTrackDropTarget}
                  onDrop={reorderTracks}
                  onMoveTrack={moveTrackByKeyboard}
                  onUpdate={updateTrack}
                />
              ))}
              {!tracks.length && loadingSong && <SkeletonLoader />}
              {!tracks.length && !loadingSong && (
                <div className="no-song-empty">
                  <div className="no-song-empty-icon">
                    <Music size={40} />
                  </div>
                  <h3 className="no-song-empty-title">{t('noSongTitle')}</h3>
                  <p className="no-song-empty-body">{t('noSongBody')}</p>
                </div>
              )}
            </div>
            <TransportBar
              onPlayPause={togglePlayback}
              onStop={stopPlayback}
              onSeek={seek}
              onMasterVolume={setMasterVolume}
              loopRange={loopRange}
              looping={looping}
              onToggleLoop={toggleLoop}
              exportingMix={exportingMix}
              exportingStems={exportingStems}
              exportPopupOpen={exportOpen}
              onToggleExportPopup={() => setExportOpen((v) => !v)}
            />
          </>
        )}
        </div>
        </ErrorBoundary>
      </div>
      {dragOver && (
        <div className="drop-overlay" role="presentation">
          <div className="drop-overlay-card">{t('dropToImport')}</div>
        </div>
      )}
      <DialogsOverlay
        renamingSong={renamingSong}
        renameArtist={renameArtist}
        renameTitle={renameTitle}
        setRenameArtist={setRenameArtist}
        setRenameTitle={setRenameTitle}
        setRenamingSong={setRenamingSong}
        renameSong={renameSong}
        confirmDialog={confirmDialog}
        setConfirmDialog={setConfirmDialog}
        duplicateSong={duplicateSong}
        setDuplicateSong={setDuplicateSong}
        resolveDuplicate={resolveDuplicate}
        conflictName={conflictName}
        setConflictName={setConflictName}
        importSourceOpen={importSourceOpen}
        youTubeUrl={youTubeUrl}
        youTubeUrlError={youTubeUrlError}
        importing={importing}
        setYouTubeUrl={setYouTubeUrl}
        setYouTubeUrlError={setYouTubeUrlError}
        importLocalFile={importLocalFile}
        importYouTubeAudio={importYouTubeAudio}
        setImportSourceOpen={setImportSourceOpen}
        settingsOpen={settingsOpen}
        storage={storage}
        theme={theme}
        setTheme={setTheme}
        connectDrive={connectDrive}
        setSettingsOpen={setSettingsOpen}
        aboutOpen={aboutOpen}
        setAboutOpen={setAboutOpen}
        ramWarning={ramWarning}
        ramGb={ramGb}
        setRamWarning={setRamWarning}
        modelDownload={modelDownload}
        modelDownloadProgress={modelDownloadProgress}
        resolveModelDownload={resolveModelDownload}
        approveModelDownload={approveModelDownload}
        exportOpen={exportOpen}
        setExportOpen={setExportOpen}
        handleExportMix={handleExportMix}
        handleExportStems={handleExportStems}
      />
    </main>
  )
}
