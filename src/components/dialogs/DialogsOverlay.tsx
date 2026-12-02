import { memo } from 'react'
import { useShallow } from 'zustand/react/shallow'
import { useDialogStore } from '../../store/useDialogStore'
import type { ThemeId } from '../../types/theme'
import type { YouTubeUrlError } from '../../utils/youtubeUrl'
import {
  RenameDialog,
  ConfirmDialog,
  DuplicateDialog,
  ImportDialog,
  SettingsDialog,
  ConflictDialog,
  AboutDialog,
  RamWarningDialog,
  ModelDownloadDialog,
  ExportPopup,
} from './index'

interface DialogsOverlayProps {
  importing: boolean
  storage: { usage: number; quota: number } | undefined
  theme: ThemeId
  setTheme: (theme: ThemeId) => void
  connectDrive: () => void
  renameSong: (artist: string, title: string) => void
  importLocalFile: () => void
  importYouTubeAudio: (url: string) => Promise<YouTubeUrlError | undefined>
  resolveDuplicate: (decision: 'replace' | 'keep' | undefined) => void
  resolveModelDownload: (approved: boolean) => void
  approveModelDownload: () => void
  dismissConflict: (name: string) => void
  handleExportMix: () => void
  handleExportStems: () => void
}

/** Renders whichever dialog the store currently reports as open. */
export const DialogsOverlay = memo(function DialogsOverlay({
  importing,
  storage,
  theme,
  setTheme,
  connectDrive,
  renameSong,
  importLocalFile,
  importYouTubeAudio,
  resolveDuplicate,
  resolveModelDownload,
  approveModelDownload,
  dismissConflict,
  handleExportMix,
  handleExportStems,
}: DialogsOverlayProps) {
  const { dialog, modelProgress, importUrl, close } = useDialogStore(
    useShallow((store) => ({
      dialog: store.dialog,
      modelProgress: store.modelProgress,
      importUrl: store.importUrl,
      close: store.close,
    })),
  )

  if (!dialog) return null

  switch (dialog.kind) {
    case 'export':
      return <ExportPopup onExportMix={handleExportMix} onExportStems={handleExportStems} onClose={close} />
    case 'rename':
      return (
        <RenameDialog
          song={dialog.song}
          onSave={(artist, title) => {
            close()
            renameSong(artist, title)
          }}
          onCancel={close}
        />
      )
    case 'duplicate':
      return (
        <DuplicateDialog
          displayName={dialog.display}
          onCancel={() => resolveDuplicate(undefined)}
          onReplace={() => resolveDuplicate('replace')}
          onKeepBoth={() => resolveDuplicate('keep')}
        />
      )
    case 'conflict':
      return (
        <ConflictDialog
          songName={dialog.name}
          onResolve={() => {
            dismissConflict(dialog.name)
            close()
          }}
          onCancel={() => {
            dismissConflict(dialog.name)
            close()
          }}
        />
      )
    case 'import':
      return (
        <ImportDialog
          initialUrl={importUrl}
          preparing={importing}
          onImportLocal={importLocalFile}
          onImportYouTube={importYouTubeAudio}
          onCancel={close}
        />
      )
    case 'settings':
      return (
        <SettingsDialog
          storage={storage}
          theme={theme}
          onThemeChange={setTheme}
          onConnectDrive={connectDrive}
          onClose={close}
        />
      )
    case 'about':
      return <AboutDialog onClose={close} />
    case 'ramWarning':
      return <RamWarningDialog ramGb={dialog.ramGb} onClose={close} />
    case 'modelDownload':
      return (
        <ModelDownloadDialog
          status={dialog.status}
          progress={modelProgress}
          onConfirm={approveModelDownload}
          onCancel={() => resolveModelDownload(false)}
        />
      )
    case 'confirm':
      return (
        <ConfirmDialog
          title={dialog.data.title}
          body={dialog.data.body}
          confirmLabel={dialog.data.confirmLabel}
          onConfirm={() => {
            const action = dialog.data.action
            close()
            void action()
          }}
          onCancel={close}
        />
      )
  }
})
