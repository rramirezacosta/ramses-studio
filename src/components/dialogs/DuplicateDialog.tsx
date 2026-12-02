import { ModalDialog } from '../ui/ModalDialog'
import { useTranslation } from '../../i18n'

interface DuplicateDialogProps {
  displayName: string
  onCancel: () => void
  onReplace: () => void
  onKeepBoth: () => void
}

/** Dialog shown when an imported song name already exists in the library. */
export function DuplicateDialog({ displayName, onCancel, onReplace, onKeepBoth }: DuplicateDialogProps) {
  const t = useTranslation()

  return (
    <ModalDialog onClose={onCancel} labelledBy="duplicate-title">
      <div className="rename-dialog confirm-dialog no-close-dialog">
        <div className="dialog-header">
          <h2 id="duplicate-title">{t('duplicateSongTitle')}</h2>
        </div>
        <p id="duplicate-body">{t('duplicateSongBody', { name: displayName })}</p>
        <div className="dialog-actions">
          <button type="button" onClick={onCancel}>
            {t('cancel')}
          </button>
          <button type="button" className="primary-button danger" onClick={onReplace}>
            {t('replaceSong')}
          </button>
          <button type="button" autoFocus className="primary-button" onClick={onKeepBoth}>
            {t('keepBoth')}
          </button>
        </div>
      </div>
    </ModalDialog>
  )
}
