import { CircleHelp, Cloud, CloudOff, Copy, Minus, Settings, Square, X } from 'lucide-react'
import { memo, useEffect, useState } from 'react'
import { useTranslation } from '../../i18n'
import { isTauri } from '../../platform'
import { UpdateIndicator } from './UpdateIndicator'

type WindowButton = 'minimize' | 'maximize' | 'close'

interface ButtonLayout {
  left: WindowButton[]
  right: WindowButton[]
}

const defaultLayout: ButtonLayout = { left: [], right: ['minimize', 'maximize', 'close'] }

interface TitleBarProps {
  onOpenSettings?: () => void
  onOpenAbout?: () => void
  drive?: { connected: boolean; syncing: boolean; error?: string; pendingChanges?: number }
}

export const TitleBar = memo(function TitleBar({ onOpenSettings, onOpenAbout, drive }: TitleBarProps) {
  const t = useTranslation()
  const [layout, setLayout] = useState<ButtonLayout>(defaultLayout)
  const [maximized, setMaximized] = useState(false)

  useEffect(() => {
    if (typeof window.api?.getWindowButtonLayout !== 'function') return
    void window.api
      .getWindowButtonLayout()
      .then(setLayout)
      .catch(() => undefined)
  }, [])

  const toggleMaximize = () => {
    void window.api
      ?.toggleWindowMaximize?.()
      .then(setMaximized)
      .catch(() => undefined)
  }

  const renderButton = (button: WindowButton) => {
    const config = {
      minimize: {
        label: t('minimize'),
        icon: <Minus size={16} />,
        action: () => {
          void window.api?.minimizeWindow?.().catch(() => undefined)
        },
      },
      maximize: {
        label: maximized ? t('restore') : t('maximize'),
        icon: maximized ? <Copy size={14} /> : <Square size={14} />,
        action: toggleMaximize,
      },
      close: {
        label: t('close'),
        icon: <X size={17} />,
        action: () => {
          void window.api?.closeWindow?.().catch(() => undefined)
        },
      },
    }[button]

    return (
      <button
        key={button}
        className={`titlebar-button titlebar-${button}`}
        type="button"
        aria-label={config.label}
        title={config.label}
        onClick={config.action}
      >
        {config.icon}
      </button>
    )
  }

  const settingsButton = (
    <button
      key="settings"
      className="titlebar-button titlebar-settings"
      type="button"
      aria-label={t('settings')}
      title={t('settings')}
      onClick={onOpenSettings}
    >
      <Settings size={15} />
    </button>
  )

  const aboutButton = (
    <button
      key="about"
      className="titlebar-button titlebar-about"
      type="button"
      aria-label={t('about')}
      title={t('about')}
      onClick={onOpenAbout}
    >
      <CircleHelp size={15} />
    </button>
  )

  const driveButton = drive ? (
    <span
      key="drive"
      className={`titlebar-drive-indicator${drive.syncing ? ' syncing' : ''}${drive.error ? ' error' : ''}`}
      title={
        drive.error
          ? drive.error
          : drive.syncing
            ? t('syncing')
            : drive.pendingChanges
              ? t('pendingChanges', { count: drive.pendingChanges })
              : t('synced')
      }
    >
      {drive.error ? <CloudOff size={15} /> : <Cloud size={15} />}
      {drive.pendingChanges ? <span className="pending-badge">{drive.pendingChanges}</span> : null}
    </span>
  ) : null

  const leftControls = [...layout.left]
  const rightControls = [...layout.right]

  // If window controls are on the right, put settings on the left (or vice versa).
  // If layout.left has buttons, put settings on the right, otherwise left.
  const hasLeftButtons = layout.left.length > 0

  return (
    <header className="titlebar">
      <div className="titlebar-window-controls">
        {hasLeftButtons ? leftControls.map(renderButton) : [settingsButton, aboutButton, driveButton].filter(Boolean)}
      </div>
      {/* The native window needs an explicit drag region for the frameless titlebar.
          "deep" covers the child labels, while buttons still block dragging so the
          update indicator stays clickable. Tauri also handles double-click
          maximize itself, so the React handler stays in the renderer. */}
      <div
        className="titlebar-drag-region"
        data-tauri-drag-region="deep"
        onDoubleClick={isTauri ? undefined : toggleMaximize}
      >
        <span className="titlebar-name">Ramses Studio</span>
        <span className="titlebar-version">v{__APP_VERSION__}</span>
        <UpdateIndicator />
      </div>
      <div className="titlebar-window-controls">
        {hasLeftButtons ? [driveButton, aboutButton, settingsButton].filter(Boolean) : rightControls.map(renderButton)}
      </div>
    </header>
  )
})
