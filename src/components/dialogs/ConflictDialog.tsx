import { ModalDialog } from '../ui/ModalDialog'
import { useTranslation } from '../../i18n'
import { useSyncStore } from '../../store/useSyncStore'

interface ConflictDialogProps {
  songName: string
  onResolve: (resolution: 'local' | 'remote' | 'both') => void
  onCancel: () => void
}

/** Dialog shown when a sync conflict is detected for a song. */
export function ConflictDialog({ songName, onResolve, onCancel }: ConflictDialogProps) {
  const t = useTranslation()
  const resolveConflict = useSyncStore((store) => store.resolveConflict)

  return (
    <ModalDialog onClose={onCancel} labelledBy="conflict-title">
      <div className="rename-dialog confirm-dialog">
        <div className="dialog-header">
          <h2 id="conflict-title">{t('conflictTitle')}</h2>
          <button type="button" className="dialog-close" onClick={onCancel} aria-label={t('close')}>
            ×
          </button>
        </div>
        <p id="conflict-body">{t('conflictBody', { name: songName })}</p>
        <div className="dialog-actions">
          <button
            type="button"
            onClick={() => {
              void resolveConflict(songName, 'local')
              onResolve('local')
            }}
          >
            {t('keepLocal')}
          </button>
          <button
            type="button"
            onClick={() => {
              void resolveConflict(songName, 'remote')
              onResolve('remote')
            }}
          >
            {t('keepRemote')}
          </button>
          <button
            type="button"
            autoFocus
            className="primary-button"
            onClick={() => {
              void resolveConflict(songName, 'both')
              onResolve('both')
            }}
          >
            {t('keepBoth')}
          </button>
        </div>
      </div>
    </ModalDialog>
  )
}
