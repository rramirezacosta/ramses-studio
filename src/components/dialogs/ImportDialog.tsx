import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { ModalDialog } from '../ui/ModalDialog'
import { useTranslation } from '../../i18n'
import { validateYouTubeUrl, type YouTubeUrlError } from '../../utils/youtubeUrl'

interface ImportDialogProps {
  initialUrl: string
  preparing: boolean
  onImportLocal: () => void
  onImportYouTube: (url: string) => Promise<YouTubeUrlError | undefined>
  onCancel: () => void
}

/** Dialog for choosing import source: local file or YouTube URL. */
export function ImportDialog({ initialUrl, preparing, onImportLocal, onImportYouTube, onCancel }: ImportDialogProps) {
  const t = useTranslation()
  const formRef = useRef<HTMLFormElement>(null)
  const inputRef = useRef<HTMLInputElement>(null)
  const menuRef = useRef<HTMLDivElement>(null)

  const [url, setUrl] = useState(initialUrl)
  const [error, setError] = useState<YouTubeUrlError>()
  const [menu, setMenu] = useState<{ x: number; y: number } | undefined>()
  const [hasSelection, setHasSelection] = useState(false)

  const updateUrl = (value: string) => {
    setUrl(value)
    setError(undefined)
  }

  const handleSubmit = (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    const validation = validateYouTubeUrl(url)
    if (validation) {
      setError(validation)
      inputRef.current?.focus()
      return
    }
    setError(undefined)
    onCancel()
    void onImportYouTube(url).then((bridgeError) => {
      if (bridgeError) {
        setError(bridgeError)
        inputRef.current?.focus()
      }
    })
  }

  const handleContextMenu = (event: React.MouseEvent) => {
    event.preventDefault()
    const input = inputRef.current
    if (input) {
      const start = input.selectionStart ?? 0
      const end = input.selectionEnd ?? 0
      setHasSelection(start !== end)
    }
    setMenu({ x: event.clientX, y: event.clientY })
  }
  useEffect(() => {
    if (!menu) return
    const dismiss = () => setMenu(undefined)
    const onPointerDown = (event: PointerEvent) => {
      if (!menuRef.current?.contains(event.target as Node)) dismiss()
    }
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') dismiss()
    }
    window.addEventListener('pointerdown', onPointerDown, true)
    window.addEventListener('keydown', onKeyDown)
    window.addEventListener('scroll', dismiss, true)
    window.addEventListener('resize', dismiss)
    return () => {
      window.removeEventListener('pointerdown', onPointerDown, true)
      window.removeEventListener('keydown', onKeyDown)
      window.removeEventListener('scroll', dismiss, true)
      window.removeEventListener('resize', dismiss)
    }
  }, [menu])

  useEffect(() => {
    if (!menu) return
    const element = menuRef.current
    if (!element || !element.offsetWidth) return
    const x = Math.min(menu.x, window.innerWidth - element.offsetWidth - 8)
    const y = Math.min(menu.y, window.innerHeight - element.offsetHeight - 8)
    if (x !== menu.x || y !== menu.y) setMenu({ ...menu, x, y })
  }, [menu])

  const executeCommand = async (command: 'cut' | 'copy' | 'paste' | 'selectAll') => {
    setMenu(undefined)
    inputRef.current?.focus()
    if (command === 'selectAll') {
      inputRef.current?.select()
      return
    }
    try {
      const clipboard = navigator.clipboard
      if (command === 'cut' || command === 'copy') {
        const input = inputRef.current
        if (input) {
          const start = input.selectionStart ?? 0
          const end = input.selectionEnd ?? 0
          await clipboard.writeText(url.slice(start, end))
          if (command === 'cut') {
            updateUrl(url.slice(0, start) + url.slice(end))
            input.setSelectionRange(start, start)
          }
        }
      } else {
        const text = await clipboard.readText()
        const input = inputRef.current
        if (input) {
          const start = input.selectionStart ?? 0
          const end = input.selectionEnd ?? 0
          updateUrl(url.slice(0, start) + text + url.slice(end))
        }
      }
    } catch {
      // Fallback for older browsers or restricted contexts.
      if (command === 'copy' || command === 'cut') {
        document.execCommand(command)
        if (command === 'cut') {
          const input = inputRef.current
          if (input) {
            const start = input.selectionStart ?? 0
            updateUrl(url.slice(0, start) + url.slice(input.selectionEnd ?? 0))
            input.setSelectionRange(start, start)
          }
        }
      }
    }
  }

  return (
    <>
      <ModalDialog onClose={onCancel} labelledBy="import-source-title">
        <form ref={formRef} className="rename-dialog import-source-dialog" onSubmit={handleSubmit} noValidate>
          <h2 id="import-source-title">{t('importAudio')}</h2>
          <p>{t('importAudioDescription')}</p>
          <button type="button" className="source-option" disabled={preparing} onClick={onImportLocal}>
            {t('chooseLocalFile')}
          </button>
          <div className="source-option-divider">{t('or')}</div>
          <label htmlFor="youtube-url">{t('youTubeLink')}</label>
          <input
            ref={inputRef}
            id="youtube-url"
            type="url"
            value={url}
            onChange={(event) => updateUrl(event.target.value)}
            aria-invalid={error ? true : undefined}
            aria-describedby={error ? 'youtube-url-error' : undefined}
            placeholder="https://www.youtube.com/watch?v=..."
            onContextMenu={handleContextMenu}
            autoFocus
            disabled={preparing}
          />
          {error && (
            <small id="youtube-url-error" className="youtube-url-error" role="alert">
              {t(error)}
            </small>
          )}
          <div className="dialog-actions">
            <button type="button" onClick={onCancel}>
              {t('cancel')}
            </button>
            <button type="submit" className="primary-button" disabled={!url.trim() || preparing}>
              {t('import')}
            </button>
          </div>
        </form>
      </ModalDialog>
      {menu &&
        createPortal(
          <div
            className="input-context-menu"
            ref={menuRef}
            style={{ left: menu.x, top: menu.y }}
            role="menu"
            aria-label={t('importAudio')}
          >
            <button type="button" role="menuitem" disabled={!hasSelection} onClick={() => executeCommand('cut')}>
              {t('cut')}
            </button>
            <button type="button" role="menuitem" disabled={!hasSelection} onClick={() => executeCommand('copy')}>
              {t('copy')}
            </button>
            <button type="button" role="menuitem" onClick={() => executeCommand('paste')}>
              {t('paste')}
            </button>
            <div className="menu-separator" />
            <button type="button" role="menuitem" onClick={() => executeCommand('selectAll')}>
              {t('selectAll')}
            </button>
          </div>,
          document.body,
        )}
    </>
  )
}
