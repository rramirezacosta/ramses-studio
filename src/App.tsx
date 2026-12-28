import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Download, Music, Repeat2, SlidersVertical, VolumeX, X } from 'lucide-react'
import { useShallow } from 'zustand/react/shallow'
import { AudioEngine } from './audio/AudioEngine'
import { SkeletonLoader } from './components/daw/SkeletonLoader'
import { TrackLane } from './components/daw/TrackLane'
import { Sidebar } from './components/layout/Sidebar'
import { ImportStatusPanel } from './components/layout/ImportStatusPanel'
import { LibraryManager } from './components/library/LibraryManager'
import { TitleBar } from './components/layout/TitleBar'
import { TransportBar } from './components/layout/TransportBar'
import { ErrorBoundary } from './components/ui/ErrorBoundary'
import { DialogsOverlay } from './components/dialogs/DialogsOverlay'
import { useGlobalShortcuts } from './hooks/useGlobalShortcuts'
import { useImportDropZone } from './hooks/useImportDropZone'
import { useImportFlow } from './hooks/useImportFlow'
import { usePlayback } from './hooks/usePlayback'
import { useScrollIdle } from './hooks/useScrollIdle'
import { useSongActions } from './hooks/useSongActions'
import { useStorageEstimate } from './hooks/useStorageEstimate'
import { useTrackReorder } from './hooks/useTrackReorder'
import { useTranslation } from './i18n'
import { useDialogStore } from './store/useDialogStore'
import { useLibraryStore } from './store/useLibraryStore'
import { setClockTime } from './store/transportClock'
import { useTransportStore } from './store/useTransportStore'
import { useSyncStore } from './store/useSyncStore'
import type { ConfirmData } from './types/dialogs'
import { loadStoredTheme, THEME_STORAGE_KEY, type ThemeId } from './types/theme'
import { songDisplayName } from './utils/songName'
import appIcon from './assets/app_512.png'

/** Hydration and sync init must happen once per process, even under StrictMode's double mount. */
let startupPromise: Promise<void> | undefined

export default function App() {
  // Lazy initializer: `new AudioEngine()` in a ref would construct on every render.
  const [engine] = useState(() => new AudioEngine())
  const t = useTranslation()
  const tRef = useRef(t)
  tRef.current = t
  const appShellRef = useRef<HTMLDivElement>(null)
  const tracksRef = useRef<HTMLDivElement>(null)
  const dismissedConflictsRef = useRef(new Set<string>())
  const ramWarningShownRef = useRef(false)
  const [error, setError] = useState<string>()
  const [notice, setNotice] = useState<string>()
  const [libraryManageView, setLibraryManageView] = useState(false)
  const [theme, setTheme] = useState<ThemeId>(loadStoredTheme)
  const [ramWarning, setRamWarning] = useState(false)
  const [ramGb, setRamGb] = useState<number>()
  const [ramChecked, setRamChecked] = useState(false)

  // Select only what App uses so unrelated store updates don't re-render the shell.
  // `useShallow` keeps the returned object (and the callbacks depending on it) stable.
  const library = useLibraryStore(
    useShallow((store) => ({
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
    })),
  )
  const sync = useSyncStore(
    useShallow((store) => ({
      connected: store.connected,
      syncing: store.syncing,
      error: store.error,
      pendingChanges: store.pendingChanges,
      syncedNames: store.syncedNames,
      conflicts: store.conflicts,
      backupSong: store.backupSong,
      removeBackup: store.removeBackup,
      freeUpSpace: store.freeUpSpace,
    })),
  )
  const setTransport = useTransportStore((store) => store.setTransport)
  const connect = useSyncStore((store) => store.connect)
  const dialog = useDialogStore((store) => store.dialog)
  const dialogOpen = dialog !== undefined
  const remoteCount = useMemo(() => library.songs.filter((song) => song.remoteOnly).length, [library.songs])
  const storage = useStorageEstimate(dialog?.kind === 'settings')
  const { hydrate } = library

  const confirm = useCallback((data: ConfirmData) => {
    useDialogStore.getState().open({ kind: 'confirm', data })
  }, [])
  const playback = usePlayback({ engine, library, setTransport, setError, setNotice, confirm, t })
  const songs = useSongActions({
    engine,
    library,
    activeSong: playback.activeSong,
    setActiveSong: playback.setActiveSong,
    tracks: playback.tracks,
    setDownloading: playback.setDownloading,
    clearActive: playback.clearActive,
    confirm,
    setError,
    setNotice,
    t,
  })
  const importFlow = useImportFlow({
    library,
    selectSong: playback.selectSong,
    setError,
    confirm,
    t,
    ramChecked,
    ramWarning,
  })
  const reorder = useTrackReorder({ tracks: playback.tracks, setTracks: playback.setTracks, t })
  const { setImportProgress, setImportStage } = importFlow

  const openImportSource = useCallback(() => {
    useDialogStore.getState().setImportUrl('')
    useDialogStore.getState().open({ kind: 'import' })
  }, [])
  const pasteUrl = useCallback((url: string) => {
    useDialogStore.getState().setImportUrl(url)
    useDialogStore.getState().open({ kind: 'import' })
  }, [])
  const dragOver = useImportDropZone(importFlow.importDroppedFile, pasteUrl, importFlow.importing)

  const connectDrive = useCallback(() => {
    useDialogStore.getState().open({ kind: 'settings' })
    void connect()
  }, [connect])

  const toggleExportPopup = useCallback(() => {
    const store = useDialogStore.getState()
    if (store.dialog?.kind === 'export') store.close()
    else store.open({ kind: 'export' })
  }, [])

  const { exportMix, exportStems } = songs
  const handleExportMix = useCallback(() => {
    void exportMix()
  }, [exportMix])
  const handleExportStems = useCallback(() => {
    void exportStems()
  }, [exportStems])

  const dismissConflict = useCallback((name: string) => {
    dismissedConflictsRef.current.add(name)
  }, [])

  useGlobalShortcuts({
    dialogOpen,
    libraryManageView,
    draggingTrack: Boolean(reorder.draggedTrackId),
    importing: importFlow.importing,
    engine,
    togglePlayback: playback.togglePlayback,
    seek: playback.seek,
    exportMix: songs.exportMix,
    openImportSource,
    closeLibraryManager: () => setLibraryManageView(false),
    endTrackDrag: reorder.endTrackDrag,
  })
  useScrollIdle(tracksRef)

  useEffect(() => {
    if (typeof window.api?.getWindowButtonLayout !== 'function') return
    void window.api
      .getWindowButtonLayout()
      .then((layout) => {
        if (appShellRef.current) {
          appShellRef.current.classList.toggle('buttons-left', layout.left.length > 0)
        }
      })
      .catch(() => undefined)
  }, [])

  useEffect(() => {
    document.documentElement.dataset.theme = theme
    try {
      localStorage.setItem(THEME_STORAGE_KEY, theme)
    } catch {
      // Ignore storage failures in restricted webviews.
    }
  }, [theme])

  useEffect(() => () => engine.destroy(), [engine])

  useEffect(() => {
    // Library hydration works without the native bridge; imports/separation need it.
    if (!startupPromise) {
      startupPromise = hydrate().then(() => useSyncStore.getState().init())
    }
    void startupPromise
    // Ask Chromium to make storage durable so eviction pressure never drops songs.
    void navigator.storage?.persist?.()
    const forceRamWarning = import.meta.env.VITE_FORCE_RAM_WARNING === 'true'
    if (forceRamWarning) {
      setRamGb(6)
      setRamWarning(true)
    }
    if (!window.api) {
      setError(tRef.current('bridgeError'))
      return
    }
    const RAM_MIN_BYTES = 7 * 1024 * 1024 * 1024
    void window.api
      .getSystemRam()
      .then((totalBytes: number) => {
        if (!forceRamWarning && totalBytes < RAM_MIN_BYTES) {
          setRamGb(Math.round(totalBytes / (1024 * 1024 * 1024)))
          setRamWarning(true)
        }
      })
      .catch(() => {
        // Non-native environments skip the check silently.
      })
      .finally(() => setRamChecked(true))
    const unsubscribe = window.api.onImportProgress(({ progress }) => {
      setImportProgress(progress)
      setImportStage(tRef.current('separatingStems'))
    })
    const unsubscribeImportStage = window.api.onImportStage(setImportStage)
    const unsubscribeModelProgress = window.api.onModelDownloadProgress((percent) => {
      useDialogStore.getState().setModelProgress(Math.min(100, Math.max(0, percent)) / 100)
    })
    return () => {
      unsubscribe()
      unsubscribeImportStage()
      unsubscribeModelProgress()
    }
  }, [hydrate, setImportProgress, setImportStage])

  const isPlaying = useTransportStore((store) => store.isPlaying)

  useEffect(() => {
    if (!isPlaying) {
      setClockTime(engine.position)
      return
    }
    let frame = 0
    const update = () => {
      // The playhead and time readout subscribe to this external clock directly;
      // it never enters React or Zustand state.
      setClockTime(engine.position)
      if (!engine.isPlaying) {
        setTransport({ isPlaying: false })
        return
      }
      frame = requestAnimationFrame(update)
    }
    frame = requestAnimationFrame(update)
    return () => cancelAnimationFrame(frame)
  }, [engine, isPlaying, setTransport])

  // Show the low-RAM warning once, before the startup model-consent prompt.
  useEffect(() => {
    if (ramWarning && !ramWarningShownRef.current) {
      ramWarningShownRef.current = true
      useDialogStore.getState().open({ kind: 'ramWarning', ramGb })
    }
  }, [ramWarning, ramGb])

  // Auto-dismiss transient status notices after a few seconds.
  useEffect(() => {
    if (!notice) return
    const timer = window.setTimeout(() => setNotice(undefined), 5000)
    return () => window.clearTimeout(timer)
  }, [notice])

  // Surface the first unresolved sync conflict as a dialog, unless the user dismissed it.
  useEffect(() => {
    const next = sync.conflicts.find((name) => !dismissedConflictsRef.current.has(name))
    if (next && !dialogOpen) useDialogStore.getState().open({ kind: 'conflict', name: next })
  }, [sync.conflicts, dialogOpen])

  return (
    <main ref={appShellRef} className="app-shell">
      <TitleBar
        onOpenSettings={() => useDialogStore.getState().open({ kind: 'settings' })}
        onOpenAbout={() => useDialogStore.getState().open({ kind: 'about' })}
        drive={
          library.songs.length === 0
            ? undefined
            : {
                connected: sync.connected,
                syncing: sync.syncing,
                error: sync.error,
                pendingChanges: sync.pendingChanges,
              }
        }
      />
      <div className="app-content">
        <Sidebar
          songs={library.songs}
          activeSong={playback.activeSong}
          loading={library.loading}
          importing={importFlow.importing}
          cancelling={importFlow.cancelling}
          importProgress={importFlow.importProgress}
          importStage={importFlow.importStage}
          syncedNames={sync.syncedNames}
          driveConnected={sync.connected}
          downloading={playback.downloading}
          remoteCount={remoteCount}
          onDriveRemove={(song) => {
            void sync.removeBackup(song.name)
          }}
          onDriveSync={(song) => {
            void sync.backupSong(song.name)
          }}
          onEvict={(song) => {
            void sync.freeUpSpace(song.name)
          }}
          onDriveDownload={playback.selectSong}
          onDownloadAll={songs.downloadAllRemote}
          onSelect={playback.selectSong}
          onImport={openImportSource}
          onCancelImport={importFlow.cancelImport}
          onRename={songs.openRename}
          onDelete={songs.deleteSong}
          onBulkDelete={songs.bulkDeleteSongs}
          onBulkSync={songs.bulkSyncSongs}
          onBulkDownload={songs.bulkDownloadSongs}
          onBulkEvict={songs.bulkEvictSongs}
          libraryManagerOpen={libraryManageView}
          onToggleLibraryManager={() => {
            if (!libraryManageView) engine.pause()
            setLibraryManageView((value) => !value)
          }}
        />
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
                      <span className="welcome-feature-icon">
                        <VolumeX size={18} />
                      </span>
                      <span>{t('welcomeMuteStems')}</span>
                    </div>
                    <div className="welcome-feature-card">
                      <span className="welcome-feature-icon">
                        <Repeat2 size={18} />
                      </span>
                      <span>{t('welcomeLoopSection')}</span>
                    </div>
                    <div className="welcome-feature-card">
                      <span className="welcome-feature-icon">
                        <SlidersVertical size={18} />
                      </span>
                      <span>{t('welcomeAdjustVolume')}</span>
                    </div>
                    <div className="welcome-feature-card">
                      <span className="welcome-feature-icon">
                        <Download size={18} />
                      </span>
                      <span>{t('welcomeExportMix')}</span>
                    </div>
                  </div>
                </div>
              </div>
            ) : libraryManageView ? (
              <LibraryManager
                onClose={() => setLibraryManageView(false)}
                songs={library.songs}
                activeSong={playback.activeSong}
                loading={library.loading}
                importing={importFlow.importing}
                cancelling={importFlow.cancelling}
                importProgress={importFlow.importProgress}
                importStage={importFlow.importStage}
                syncedNames={sync.syncedNames}
                driveConnected={sync.connected}
                downloading={playback.downloading}
                remoteCount={remoteCount}
                onDriveRemove={(song) => {
                  void sync.removeBackup(song.name)
                }}
                onDriveSync={(song) => {
                  void sync.backupSong(song.name)
                }}
                onEvict={(song) => {
                  void sync.freeUpSpace(song.name)
                }}
                onDriveDownload={playback.selectSong}
                onDownloadAll={songs.downloadAllRemote}
                onCancelImport={importFlow.cancelImport}
                onRename={songs.openRename}
                onDelete={songs.deleteSong}
                onBulkDelete={songs.bulkDeleteSongs}
                onBulkSync={songs.bulkSyncSongs}
                onBulkDownload={songs.bulkDownloadSongs}
                onBulkEvict={songs.bulkEvictSongs}
              />
            ) : (
              <>
                <div className="timeline-header">
                  <span>TRACK</span>
                  <span>{playback.activeSong ? songDisplayName(playback.activeSong) : t('selectSongHint')}</span>
                </div>
                {(error || library.unavailable) && (
                  <div className="error-message" role="alert">
                    <span>{error ?? t('readingLibraryFailed', { message: library.unavailable ?? '' })}</span>
                    {error && (
                      <button
                        type="button"
                        className="banner-dismiss"
                        onClick={() => setError(undefined)}
                        aria-label={t('close')}
                        title={t('close')}
                      >
                        <X size={14} />
                      </button>
                    )}
                  </div>
                )}
                {notice && (
                  <div className="status-message" role="status">
                    <span>{notice}</span>
                    <button
                      type="button"
                      className="banner-dismiss"
                      onClick={() => setNotice(undefined)}
                      aria-label={t('close')}
                      title={t('close')}
                    >
                      <X size={14} />
                    </button>
                  </div>
                )}
                <div className="tracks" ref={tracksRef}>
                  <div className="track-reorder-announcement" role="status" aria-live="polite" aria-atomic="true">
                    {reorder.trackMoveAnnouncement}
                  </div>
                  {playback.tracks.map((track, index) => (
                    <TrackLane
                      key={track.id}
                      track={track}
                      index={index}
                      onSeek={playback.seek}
                      loopRange={playback.loopRange}
                      onRangeChange={playback.updateLoopRange}
                      onRangeCommit={playback.startLoopRange}
                      onClearRange={playback.clearLoopRange}
                      onRemove={playback.deleteStem}
                      dragging={reorder.draggedTrackId === track.id}
                      trackDragActive={Boolean(reorder.draggedTrackId)}
                      dropPosition={
                        reorder.trackDropTarget?.trackId === track.id
                          ? reorder.trackDropTarget.after
                            ? 'after'
                            : 'before'
                          : undefined
                      }
                      onDragStart={reorder.startTrackDrag}
                      onDragEnd={reorder.endTrackDrag}
                      onDragPosition={reorder.updateTrackDropTarget}
                      onDragLeave={reorder.clearTrackDropTarget}
                      onDrop={reorder.dropTrack}
                      onMoveTrack={reorder.moveTrackByKeyboard}
                      onUpdate={playback.updateTrack}
                    />
                  ))}
                  {!playback.tracks.length && playback.loadingSong && <SkeletonLoader />}
                  {!playback.tracks.length && !playback.loadingSong && (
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
                  onPlayPause={playback.togglePlayback}
                  onStop={playback.stopPlayback}
                  onSeek={playback.seek}
                  onMasterVolume={playback.setMasterVolume}
                  loopRange={playback.loopRange}
                  looping={playback.looping}
                  onToggleLoop={playback.toggleLoop}
                  exportingMix={songs.exportingMix}
                  exportingStems={songs.exportingStems}
                  exportPopupOpen={dialog?.kind === 'export'}
                  onToggleExportPopup={toggleExportPopup}
                />
              </>
            )}
          </div>
        </ErrorBoundary>
      </div>
      <ImportStatusPanel
        importing={importFlow.importing}
        cancelling={importFlow.cancelling}
        progress={importFlow.importProgress}
        stage={importFlow.importStage}
        failure={importFlow.importFailure}
        onCancel={importFlow.cancelImport}
        onRetry={importFlow.retryYouTubeImport}
        onChooseLocalFile={importFlow.importLocalFile}
        onDismiss={importFlow.dismissImportFailure}
      />
      {dragOver && (
        <div className="drop-overlay" role="presentation">
          <div className="drop-overlay-card">{t('dropToImport')}</div>
        </div>
      )}
      <DialogsOverlay
        importing={importFlow.importing}
        storage={storage}
        theme={theme}
        setTheme={setTheme}
        connectDrive={connectDrive}
        renameSong={(artist, title) => {
          if (dialog?.kind === 'rename') void songs.renameSong(dialog.song, artist, title)
        }}
        importLocalFile={importFlow.importLocalFile}
        importYouTubeAudio={importFlow.importYouTubeAudio}
        resolveDuplicate={importFlow.resolveDuplicate}
        resolveModelDownload={importFlow.resolveModelDownload}
        approveModelDownload={importFlow.approveModelDownload}
        dismissConflict={dismissConflict}
        handleExportMix={handleExportMix}
        handleExportStems={handleExportStems}
      />
    </main>
  )
}
