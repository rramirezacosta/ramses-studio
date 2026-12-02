import { ModalDialog } from '../ui/ModalDialog'
import { useTranslation } from '../../i18n'

interface ConfirmDialogProps {
  title: string
  body: string
  confirmLabel?: string
  onConfirm: () => void
  onCancel: () => void
}

/** Generic confirmation modal with a title, body text, and confirm/cancel actions. */
export function ConfirmDialog({ title, body, confirmLabel, onConfirm, onCancel }: ConfirmDialogProps) {
  const t = useTranslation()

  return (
    <ModalDialog onClose={onCancel} labelledBy="confirm-title" describedBy="confirm-body">
      <div className="rename-dialog confirm-dialog no-close-dialog">
        <div className="dialog-header">
          <h2 id="confirm-title">{title}</h2>
        </div>
        <p id="confirm-body">{body}</p>
        <div className="dialog-actions">
          <button type="button" onClick={onCancel}>
            {t('cancel')}
          </button>
          <button type="button" autoFocus className="primary-button danger" onClick={onConfirm}>
            {confirmLabel ?? t('delete')}
          </button>
        </div>
      </div>
    </ModalDialog>
  )
}
