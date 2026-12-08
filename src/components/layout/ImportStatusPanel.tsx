import { useEffect, useState } from 'react'
import { AlertCircle, Check, FileAudio, LoaderCircle, RefreshCw, X } from 'lucide-react'
import { useTranslation } from '../../i18n'
import type { ImportFailure } from '../../hooks/useImportFlow'

interface ImportStatusPanelProps {
  importing: boolean
  cancelling: boolean
  progress?: number
  stage?: string
  failure?: ImportFailure
  onCancel: () => void
  onRetry: () => void
  onChooseLocalFile: () => void
  onDismiss: () => void
}

export function ImportStatusPanel({
  importing,
  cancelling,
  progress,
  stage,
  failure,
  onCancel,
  onRetry,
  onChooseLocalFile,
  onDismiss,
}: ImportStatusPanelProps) {
  const t = useTranslation()
  const [copied, setCopied] = useState(false)

  useEffect(() => setCopied(false), [failure?.details])

  if (!importing && !failure) return null

  const percent = progress === undefined ? undefined : Math.round(Math.max(0, Math.min(1, progress)) * 100)
  const copyDetails = async () => {
    const details = failure?.details ?? ''
    try {
      await navigator.clipboard.writeText(details)
      setCopied(true)
    } catch {
      const input = document.createElement('textarea')
      input.value = details
      input.style.position = 'fixed'
      input.style.opacity = '0'
      document.body.appendChild(input)
      input.select()
      const copiedToClipboard = document.execCommand('copy')
      input.remove()
      setCopied(copiedToClipboard)
    }
  }

  return (
    <section
      className={`import-status-panel${failure ? ' has-error' : ''}`}
      role={failure ? 'alert' : 'status'}
      aria-live={failure ? 'assertive' : 'polite'}
      aria-busy={importing}
    >
      <div className="import-status-heading">
        <span className="import-status-icon" aria-hidden="true">
          {failure ? <AlertCircle size={17} /> : <LoaderCircle size={17} />}
        </span>
        <div className="import-status-copy">
          <h2>{failure ? t('importFailedTitle') : t('importSong')}</h2>
          <p>{failure?.message ?? stage ?? t('preparingImport')}</p>
        </div>
        {failure && (
          <button type="button" className="import-status-dismiss" onClick={onDismiss} aria-label={t('close')}>
            <X size={15} />
          </button>
        )}
      </div>

      {importing && (
        <>
          {percent !== undefined && (
            <div
              className="import-status-progress"
              role="progressbar"
              aria-valuemin={0}
              aria-valuemax={100}
              aria-valuenow={percent}
              aria-label={stage ?? t('importSong')}
            >
              <span style={{ width: `${percent}%` }} />
            </div>
          )}
          <div className="import-status-actions">
            <button type="button" onClick={onCancel} disabled={cancelling}>
              {cancelling ? t('cancelling') : t('cancel')}
            </button>
          </div>
        </>
      )}

      {failure && (
        <>
          <div className="import-status-actions">
            {failure.retryable && (
              <button type="button" className="primary-button" onClick={onRetry}>
                <RefreshCw size={14} /> {t('retryImport')}
              </button>
            )}
            <button type="button" onClick={onChooseLocalFile}>
              <FileAudio size={14} /> {t('chooseLocalFile')}
            </button>
          </div>
          <details className="import-status-details">
            <summary>{t('technicalDetails')}</summary>
            <pre>{failure.details}</pre>
            <button type="button" className="import-status-copy-button" onClick={() => void copyDetails()}>
              {copied ? <Check size={13} /> : null} {copied ? t('copied') : t('copy')}
            </button>
          </details>
        </>
      )}
    </section>
  )
}
