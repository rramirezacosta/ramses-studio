import { useState } from 'react'
import { ModalDialog } from '../ui/ModalDialog'
import { useTranslation } from '../../i18n'
import appIcon from '../../assets/app_512.png'

interface AboutDialogProps {
  onClose: () => void
}

/** About dialog showing app version, description, and links. */
export function AboutDialog({ onClose }: AboutDialogProps) {
  const t = useTranslation()
  const [iconPulse, setIconPulse] = useState(false)

  const handleIconClick = () => {
    setIconPulse(true)
    setTimeout(() => setIconPulse(false), 600)
  }

  return (
    <ModalDialog onClose={onClose} labelledBy="about-title" disableTabNavigation>
      <div className="rename-dialog about-dialog">
        <div className="about-header">
          <div className="about-icon-wrapper" onClick={handleIconClick}>
            <img
              src={appIcon}
              alt=""
              className={`about-icon${iconPulse ? ' about-icon-pulse' : ''}`}
              onError={(event) => {
                ;(event.target as HTMLImageElement).style.display = 'none'
              }}
            />
          </div>
          <h2 id="about-title" className="about-title">
            Ramses Studio
          </h2>
          <span className="about-version-badge">
            {t('version')} {__APP_VERSION__}
          </span>
        </div>
        <div className="about-info-card">
          <p className="about-description">{t('aboutDescription')}</p>
          <p className="about-model">{t('aboutModel')}</p>
          <p className="about-license">{t('aboutLicense')}</p>
        </div>
        <div className="about-links-row">
          <a href="https://github.com/rramirezacosta/ramses-studio" target="_blank" rel="noopener noreferrer">
            {t('aboutSource')}
          </a>
          <span className="about-links-separator">·</span>
          <a
            href="https://rramirezacosta.github.io/ramses-studio/privacy.html"
            target="_blank"
            rel="noopener noreferrer"
          >
            {t('aboutPrivacy')}
          </a>
          <span className="about-links-separator">·</span>
          <a href="https://rramirezacosta.github.io/ramses-studio/terms.html" target="_blank" rel="noopener noreferrer">
            {t('aboutTerms')}
          </a>
        </div>
      </div>
    </ModalDialog>
  )
}
