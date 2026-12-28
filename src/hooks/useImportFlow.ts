import { useCallback, useEffect, useRef, useState } from 'react'
import { decodeAudio } from '../components/stemsplitter/audio/decode'
import { encodeMp3 } from '../components/stemsplitter/audio/mp3'
import { createCoverArt } from '../components/stemsplitter/audio/cover'
import type { Translate } from '../i18n'
import { LibraryQuotaError } from '../store/useLibraryStore'
import { useDialogStore } from '../store/useDialogStore'
import { useSyncStore } from '../store/useSyncStore'
import type { Song } from '../types/audio'
import type { ConfirmData } from '../types/dialogs'
import type { StemName } from '../components/stemsplitter/types'
import type { YouTubeUrlError } from '../utils/youtubeUrl'
import { errorMessage } from '../utils/errorMessage'
import { songDisplayName, songNameFromSource } from '../utils/songName'

type LibraryActions = {
  hasName: (name: string) => boolean
  deleteSong: (name: string) => Promise<void>
  uniqueName: (base: string) => string
  persistSeparation: (name: string, stems: Record<string, Uint8Array>, cover: Uint8Array | null) => Promise<Song>
}

interface Params {
  library: LibraryActions
  selectSong: (song: Song) => Promise<void>
  setError: (message?: string) => void
  confirm: (data: ConfirmData) => void
  t: Translate
  ramChecked: boolean
  ramWarning: boolean
}

export interface ImportFailure {
  message: string
  details: string
  retryable: boolean
}

/** Validation errors from the native bridge carry a stable code, never translated prose. */
function youtubeUrlValidationError(reason: unknown): YouTubeUrlError | undefined {
  if (!reason || typeof reason !== 'object' || !('code' in reason)) return
  const code = (reason as { code?: unknown }).code
  if (code === 'invalidYouTubeUrl' || code === 'notYouTubeUrl' || code === 'unsupportedYouTubePlaylist') return code
}

/** Import pipeline: local files, YouTube URLs, cancellation, model consent and duplicate prompts. */
export function useImportFlow({ library, selectSong, setError, confirm, t, ramChecked, ramWarning }: Params) {
  const [importing, setImporting] = useState(false)
  const [cancelling, setCancelling] = useState(false)
  const [importProgress, setImportProgress] = useState<number>()
  const [importStage, setImportStage] = useState<string>()
  const [importFailure, setImportFailure] = useState<ImportFailure>()
  const importAbortRef = useRef<AbortController | null>(null)
  const activeImportSourceRef = useRef<'local' | 'youtube' | null>(null)
  const retryYouTubeUrlRef = useRef<string>()
  const modelSetupRef = useRef<Promise<boolean> | null>(null)
  const startupModelCheckRef = useRef(false)
  const duplicateResolveRef = useRef<((decision: 'replace' | 'keep' | undefined) => void) | null>(null)
  const modelDownloadResolveRef = useRef<((approved: boolean) => void) | null>(null)

  const closeDialog = useCallback(() => useDialogStore.getState().close(), [])

  const resolveDuplicate = useCallback(
    (decision: 'replace' | 'keep' | undefined) => {
      closeDialog()
      duplicateResolveRef.current?.(decision)
      duplicateResolveRef.current = null
    },
    [closeDialog],
  )

  const resolveModelDownload = useCallback(
    (approved: boolean) => {
      if (!approved) {
        closeDialog()
        useDialogStore.getState().setModelProgress(undefined)
      }
      modelDownloadResolveRef.current?.(approved)
      modelDownloadResolveRef.current = null
    },
    [closeDialog],
  )

  // If another dialog replaces an active duplicate/modelDownload prompt (or
  // closes it externally), settle any pending promise so importSong never hangs.
  useEffect(() => {
    const unsubscribe = useDialogStore.subscribe((state) => {
      if (state.dialog?.kind !== 'duplicate' && duplicateResolveRef.current) {
        const resolve = duplicateResolveRef.current
        duplicateResolveRef.current = null
        resolve(undefined)
      }
      if (state.dialog?.kind !== 'modelDownload' && modelDownloadResolveRef.current) {
        const resolve = modelDownloadResolveRef.current
        modelDownloadResolveRef.current = null
        resolve(false)
      }
    })
    return () => {
      unsubscribe()
      duplicateResolveRef.current?.(undefined)
      duplicateResolveRef.current = null
      modelDownloadResolveRef.current?.(false)
      modelDownloadResolveRef.current = null
    }
  }, [])

  const approveModelDownload = useCallback(() => {
    // Keep the consent popup open so it can host the download progress bar.
    useDialogStore.getState().setModelProgress(0)
    modelDownloadResolveRef.current?.(true)
    modelDownloadResolveRef.current = null
  }, [])

  /** Check, ask for consent and download once; shared by startup and imports. */
  const ensureModelAvailable = useCallback(async (): Promise<boolean> => {
    // If startup and an import overlap, join the same prompt instead of opening two.
    if (modelSetupRef.current) return modelSetupRef.current
    const setup = (async () => {
      const status = await window.api.modelStatus()
      if (status.installed) return true
      useDialogStore.getState().open({ kind: 'modelDownload', status })
      const approved = await new Promise<boolean>((resolve) => {
        modelDownloadResolveRef.current = resolve
      })
      if (!approved) return false
      try {
        await window.api.downloadModel()
        return true
      } catch (reason) {
        // A cancelled import already reported its own outcome; don't double-report.
        if (importAbortRef.current?.signal.aborted) return false
        const details = errorMessage(reason, t('unknownImportError'))
        const message = t('modelDownloadFailed', { message: details })
        if (activeImportSourceRef.current) {
          setImportFailure({
            message,
            details,
            retryable: activeImportSourceRef.current === 'youtube',
          })
        } else {
          setError(message)
        }
        return false
      } finally {
        closeDialog()
        useDialogStore.getState().setModelProgress(undefined)
      }
    })()
    modelSetupRef.current = setup
    try {
      return await setup
    } finally {
      modelSetupRef.current = null
    }
  }, [closeDialog, setError, t])

  const importSong = useCallback(
    async (
      prepareImport: () => Promise<{ sourceName: string; thumbnailPath?: string } | null>,
      onPrepareError?: (reason: unknown) => boolean,
      source: 'local' | 'youtube' = 'local',
    ) => {
      if (importAbortRef.current) return
      const controller = new AbortController()
      importAbortRef.current = controller
      activeImportSourceRef.current = source
      let jobId: string | undefined
      let prepared: { sourceName: string; thumbnailPath?: string } | null = null
      setImporting(true)
      setImportProgress(0)
      setImportStage(t('preparingImport'))
      setImportFailure(undefined)
      setError(undefined)
      try {
        try {
          prepared = await prepareImport()
        } catch (reason) {
          if (onPrepareError?.(reason)) return
          throw reason
        }
        if (!prepared || controller.signal.aborted) return
        closeDialog()
        // Re-importing an existing song gets a prompt: replace the old copy or keep both,
        // so a double import never silently creates surprise duplicates.
        // On 'replace', we defer overwriting until persistSeparation succeeds so a
        // cancelled or failed import never destroys the user's working song.
        let name = songNameFromSource(prepared.sourceName)
        if (library.hasName(name)) {
          useDialogStore.getState().open({ kind: 'duplicate', name, display: songDisplayName(name) })
          const decision = await new Promise<'replace' | 'keep' | undefined>((resolve) => {
            duplicateResolveRef.current = resolve
          })
          if (!decision || controller.signal.aborted) return
          if (decision === 'keep') name = library.uniqueName(name)
        }
        // The popup normally appears at startup; re-check here in case the model
        // was removed or the startup prompt was declined before importing.
        if (!(await ensureModelAvailable()) || controller.signal.aborted) return
        setImportStage(t('decodingAudio'))
        let buffer: ArrayBuffer | null = await window.api.readFileBuffer(prepared.sourceName)
        // Extract cover art before decoding so the raw input buffer can be
        // released before separation and MP3 encoding begin.
        let cover: Uint8Array | null = null
        try {
          if (prepared.thumbnailPath) {
            const thumbnail = await window.api.readFileBuffer(prepared.thumbnailPath)
            cover = await createCoverArt(thumbnail, controller.signal)
          }
          if (!cover) cover = await createCoverArt(buffer, controller.signal)
        } catch {
          cover = null
        }
        if (controller.signal.aborted) return
        let audio: Awaited<ReturnType<typeof decodeAudio>> | null = await decodeAudio(buffer, controller.signal)
        buffer = null
        if (controller.signal.aborted) return
        setImportStage(t('separatingStems'))
        const separated = await window.api.separateStems(audio)
        audio = null
        jobId = separated.jobId
        if (controller.signal.aborted) return

        setImportStage(t('encodingStems'))
        const currentJobId = separated.jobId
        // Encode stems with bounded concurrency (2 workers) instead of pulling
        // all 6 uncompressed WAVs into renderer RAM simultaneously.
        const encodedEntries: Array<readonly [string, Uint8Array]> = []
        const queue = [...separated.stems]
        const workerCount = Math.min(2, queue.length)
        await Promise.all(
          Array.from({ length: workerCount }, async () => {
            while (queue.length > 0) {
              if (controller.signal.aborted) return
              const stemName = queue.shift()
              if (!stemName) return
              const wav = await window.api.takeStem(currentJobId, stemName as StemName)
              if (controller.signal.aborted) return
              const mp3 = await encodeMp3(wav, controller.signal)
              encodedEntries.push([stemName, mp3] as const)
            }
          }),
        )
        const stems = Object.fromEntries(encodedEntries) as Record<StemName, Uint8Array>
        if (controller.signal.aborted) return

        setImportStage(t('savingSong'))
        const song = await library.persistSeparation(name, stems, cover)
        await selectSong(song)
        // Push the new song to Drive in the background once connected.
        useSyncStore.getState().scheduleSync()
      } catch (reason) {
        if (controller.signal.aborted || (reason instanceof Error && reason.name === 'AbortError')) return
        if (reason instanceof LibraryQuotaError) {
          setImportFailure({ message: t('storageFull'), details: t('storageFull'), retryable: source === 'youtube' })
          return
        }
        const details = errorMessage(reason, t('unknownImportError'))
        setImportFailure({
          message: source === 'youtube' ? t('youtubeImportFailed') : t('importFailed', { message: details }),
          details,
          retryable: source === 'youtube',
        })
      } finally {
        if (jobId) void window.api.discardStems(jobId).catch(() => undefined)
        if (prepared) {
          const paths = [prepared.sourceName, prepared.thumbnailPath].filter((path): path is string => Boolean(path))
          await window.api.cleanupImport(paths).catch(() => undefined)
        }
        importAbortRef.current = null
        activeImportSourceRef.current = null
        setImporting(false)
        setImportProgress(undefined)
        setImportStage(undefined)
        setCancelling(false)
      }
    },
    [closeDialog, ensureModelAvailable, library, selectSong, setError, t],
  )

  const abortImport = useCallback(() => {
    if (cancelling) return
    setCancelling(true)
    importAbortRef.current?.abort()
    // Dismiss any pending consent or duplicate prompt so importSong's await settles.
    resolveDuplicate(undefined)
    resolveModelDownload(false)
    void window.api.cancelImport?.()
  }, [cancelling, resolveDuplicate, resolveModelDownload])

  const cancelImport = useCallback(() => {
    if (!importing || cancelling) return
    confirm({
      title: t('cancelImportTitle'),
      body: t('cancelImportBody'),
      confirmLabel: t('cancelImportConfirm'),
      action: async () => abortImport(),
    })
  }, [abortImport, cancelling, confirm, importing, t])

  const importLocalFile = useCallback(() => {
    if (importAbortRef.current) return
    void importSong(() => window.api.prepareImport())
  }, [importSong])

  const importYouTubeAudio = useCallback(
    async (url: string): Promise<YouTubeUrlError | undefined> => {
      if (importAbortRef.current) return undefined
      const trimmed = url.trim()
      if (!trimmed) return undefined
      retryYouTubeUrlRef.current = trimmed
      let validationError: YouTubeUrlError | undefined
      await importSong(
        () => window.api.prepareYouTubeImport(trimmed),
        (reason) => {
          validationError = youtubeUrlValidationError(reason)
          if (validationError) {
            const message = t(validationError)
            setImportFailure({ message, details: message, retryable: false })
            return true
          }
          // Close the dialog so the persistent import recovery panel is visible.
          closeDialog()
          return false
        },
        'youtube',
      )
      if (validationError) retryYouTubeUrlRef.current = undefined
      return validationError
    },
    [closeDialog, importSong, t],
  )

  const importDroppedFile = useCallback(
    async (file: File) => {
      if (importAbortRef.current) return
      try {
        const staged = await window.api.stageFileBuffer(file.name, new Uint8Array(await file.arrayBuffer()))
        await importSong(async () => ({ sourceName: staged }))
      } catch (reason) {
        const details = errorMessage(reason, t('unknownImportError'))
        setImportFailure({ message: t('importFailed', { message: details }), details, retryable: false })
      }
    },
    [importSong, t],
  )

  const retryYouTubeImport = useCallback(() => {
    const url = retryYouTubeUrlRef.current
    if (url) void importYouTubeAudio(url)
  }, [importYouTubeAudio])

  // Offer the model download on launch, but after the low-RAM warning so the
  // two dialogs never stack. A ref keeps this to one check per mount.
  useEffect(() => {
    if (!window.api || !ramChecked || ramWarning || startupModelCheckRef.current) return
    startupModelCheckRef.current = true
    void ensureModelAvailable().catch(() => undefined)
  }, [ensureModelAvailable, ramChecked, ramWarning])

  return {
    importing,
    cancelling,
    importProgress,
    importStage,
    importFailure,
    setImportProgress,
    setImportStage,
    importLocalFile,
    importYouTubeAudio,
    importDroppedFile,
    retryYouTubeImport,
    dismissImportFailure: () => setImportFailure(undefined),
    cancelImport,
    resolveDuplicate,
    resolveModelDownload,
    approveModelDownload,
    closeDialog,
  }
}
