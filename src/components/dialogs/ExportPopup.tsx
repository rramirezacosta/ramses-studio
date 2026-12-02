import { ModalDialog } from '../ui/ModalDialog'
import { useTranslation } from '../../i18n'

interface ExportPopupProps {
  onExportMix: () => void
  onExportStems: () => void
  onClose: () => void
}

/** Popup menu for choosing export format: mix or individual stems. */
export function ExportPopup({ onExportMix, onExportStems, onClose }: ExportPopupProps) {
  const t = useTranslation()

  return (
    <ModalDialog onClose={onClose} label={t('export')}>
      <div className="export-popup">
        <button
          type="button"
          onClick={() => {
            onClose()
            onExportMix()
          }}
          autoFocus
        >
          {t('exportCurrentMix')}
        </button>
        <button
          type="button"
          onClick={() => {
            onClose()
            onExportStems()
          }}
        >
          {t('exportStems')}
        </button>
      </div>
    </ModalDialog>
  )
}
