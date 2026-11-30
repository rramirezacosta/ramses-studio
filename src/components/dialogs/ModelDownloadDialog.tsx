import { useEffect, useRef } from 'react'
import { useTranslation } from '../../i18n'
import { useDialogFocusTrap } from '../../hooks/useDialogFocusTrap'
import type { ModelStatus } from '../../types/platform'

interface ModelDownloadDialogProps {
  status: ModelStatus
  onConfirm: () => void
  onCancel: () => void
}

/** Human-readable size for the consent copy (258,159,781 bytes ≈ 246 MB). */
function formatSize(bytes: number): string {
  return `~${Math.round(bytes / (1024 * 1024))} MB`
}

/** Consent popup shown when the ONNX model is not installed yet. */
export function ModelDownloadDialog({ status, onConfirm, onCancel }: ModelDownloadDialogProps) {
  const t = useTranslation()
  const dialogRef = useRef<HTMLDivElement>(null)
  useDialogFocusTrap(dialogRef, true)

  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onCancel()
    }
    window.addEventListener('keydown', handleKeyDown)
    return () => window.removeEventListener('keydown', handleKeyDown)
  }, [onCancel])

  const size = formatSize(status.sizeBytes)
  return (
    <div className="dialog-backdrop" role="presentation" onClick={onCancel}>
      <div
        ref={dialogRef}
        className="rename-dialog confirm-dialog model-download-dialog"
        onClick={(event) => event.stopPropagation()}
        role="dialog"
        aria-modal="true"
        aria-labelledby="model-download-title"
        aria-describedby="model-download-body"
      >
        <div className="dialog-header">
          <h2 id="model-download-title">{t('modelDownloadTitle')}</h2>
          <button type="button" className="dialog-close" onClick={onCancel} aria-label={t('close')}>×</button>
        </div>
        <p id="model-download-body">{t('modelDownloadBody', { size, source: status.source })}</p>
        <p className="model-download-disclaimer">{t('modelDownloadDisclaimer', { source: status.source })}</p>
        <div className="dialog-actions">
          <button type="button" onClick={onCancel}>{t('cancel')}</button>
          <button type="button" autoFocus className="primary-button" onClick={onConfirm}>
            {t('modelDownloadConfirm', { size })}
          </button>
        </div>
      </div>
    </div>
  )
}
