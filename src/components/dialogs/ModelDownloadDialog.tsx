import { useEffect, useRef } from 'react'
import { useTranslation } from '../../i18n'
import { useDialogFocusTrap } from '../../hooks/useDialogFocusTrap'
import type { ModelStatus } from '../../types/platform'

interface ModelDownloadDialogProps {
  status: ModelStatus
  /** 0..1 once the download starts; undefined while asking for consent. */
  progress?: number
  onConfirm: () => void
  onCancel: () => void
}

/** Human-readable size for the consent copy (258,159,781 bytes ≈ 246 MB). */
function formatSize(bytes: number): string {
  return `~${Math.round(bytes / (1024 * 1024))} MB`
}

/** Consent popup shown when the ONNX model is not installed yet. */
export function ModelDownloadDialog({ status, progress, onConfirm, onCancel }: ModelDownloadDialogProps) {
  const t = useTranslation()
  const dialogRef = useRef<HTMLDivElement>(null)
  useDialogFocusTrap(dialogRef, true)

  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && progress === undefined) onCancel()
    }
    window.addEventListener('keydown', handleKeyDown)
    return () => window.removeEventListener('keydown', handleKeyDown)
  }, [onCancel, progress])

  // The confirm button disappears once the download starts; keep focus in the dialog.
  useEffect(() => {
    if (progress !== undefined) dialogRef.current?.focus()
  }, [progress])

  const size = formatSize(status.sizeBytes)
  return (
    <div
      className="dialog-backdrop"
      role="presentation"
      onClick={() => { if (progress === undefined) onCancel() }}
    >
      <div
        ref={dialogRef}
        tabIndex={-1}
        className="rename-dialog confirm-dialog model-download-dialog no-close-dialog"
        onClick={(event) => event.stopPropagation()}
        role="dialog"
        aria-modal="true"
        aria-labelledby="model-download-title"
        aria-describedby="model-download-body"
      >
        <div className="dialog-header">
          <h2 id="model-download-title">{t('modelDownloadTitle')}</h2>
        </div>
        <p id="model-download-body">{t('modelDownloadBody', { size, source: status.source })}</p>
        <p className="model-download-disclaimer">{t('modelDownloadDisclaimer', { source: status.source })}</p>
        {progress === undefined ? (
          <div className="dialog-actions">
            <button type="button" onClick={onCancel}>{t('modelDownloadLater')}</button>
            <button type="button" autoFocus className="primary-button" onClick={onConfirm}>
              {t('modelDownloadConfirm', { size })}
            </button>
          </div>
        ) : (
          <div className="model-download-progress" role="status" aria-live="polite">
            <div
              className="library-progress-bar"
              role="progressbar"
              aria-valuemin={0}
              aria-valuemax={100}
              aria-valuenow={Math.round(progress * 100)}
            >
              <div className="library-progress-fill" style={{ width: `${Math.round(progress * 100)}%` }} />
            </div>
            <span className="library-progress-label">{Math.round(progress * 100)}%</span>
          </div>
        )}
      </div>
    </div>
  )
}
