import { beforeEach, describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen } from '@testing-library/react'
import { DialogsOverlay } from './DialogsOverlay'
import { useDialogStore } from '../../store/useDialogStore'

const props = {
  importing: false,
  storage: undefined,
  theme: 'midnight' as const,
  setTheme: vi.fn(),
  connectDrive: vi.fn(),
  renameSong: vi.fn(),
  importLocalFile: vi.fn(),
  importYouTubeAudio: vi.fn(async () => undefined),
  resolveDuplicate: vi.fn(),
  resolveModelDownload: vi.fn(),
  approveModelDownload: vi.fn(),
  dismissConflict: vi.fn(),
  handleExportMix: vi.fn(),
  handleExportStems: vi.fn(),
}

describe('DialogsOverlay', () => {
  beforeEach(() => {
    useDialogStore.setState({ dialog: undefined, modelProgress: undefined })
  })

  it('renders the open dialog as a native modal and closes on Cancel', () => {
    const action = vi.fn(async () => {})
    useDialogStore.getState().open({
      kind: 'confirm',
      data: { title: 'Delete song?', body: 'This cannot be undone.', action },
    })
    render(<DialogsOverlay {...props} />)

    const dialog = screen.getByRole('dialog', { name: 'Delete song?' })
    expect(dialog).toHaveAttribute('open')
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
    expect(useDialogStore.getState().dialog).toBeUndefined()
  })

  it('closes the import dialog immediately when importing a YouTube URL', () => {
    const importYouTubeAudio = vi.fn(() => new Promise<undefined>(() => {}))
    useDialogStore.getState().open({ kind: 'import' })
    render(<DialogsOverlay {...props} importYouTubeAudio={importYouTubeAudio} />)

    fireEvent.change(screen.getByPlaceholderText('https://www.youtube.com/watch?v=...'), {
      target: { value: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ' },
    })
    fireEvent.click(screen.getByRole('button', { name: 'Import' }))

    expect(importYouTubeAudio).toHaveBeenCalledWith('https://www.youtube.com/watch?v=dQw4w9WgXcQ')
    expect(useDialogStore.getState().dialog).toBeUndefined()
  })

  it('keeps Tab navigation enabled in other dialogs', () => {
    useDialogStore.getState().open({
      kind: 'confirm',
      data: { title: 'Delete song?', body: 'This cannot be undone.', action: vi.fn(async () => {}) },
    })
    render(<DialogsOverlay {...props} />)

    const event = new KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true })
    screen.getByRole('dialog').dispatchEvent(event)

    expect(event.defaultPrevented).toBe(false)
  })

  it('closes on the native cancel (Escape) event', () => {
    useDialogStore.getState().open({ kind: 'about' })
    render(<DialogsOverlay {...props} />)

    const dialog = screen.getByRole('dialog')
    fireEvent(dialog, new Event('cancel'))
    expect(useDialogStore.getState().dialog).toBeUndefined()
  })

  it('prevents Tab navigation in the Settings dialog', () => {
    useDialogStore.getState().open({ kind: 'settings' })
    render(<DialogsOverlay {...props} />)

    const dialog = screen.getByRole('dialog')
    const forwardTab = new KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true })
    const backwardTab = new KeyboardEvent('keydown', {
      key: 'Tab',
      shiftKey: true,
      bubbles: true,
      cancelable: true,
    })
    dialog.dispatchEvent(forwardTab)
    dialog.dispatchEvent(backwardTab)

    expect(forwardTab.defaultPrevented).toBe(true)
    expect(backwardTab.defaultPrevented).toBe(true)
  })

  it('prevents Tab and Shift+Tab navigation in the About dialog', () => {
    useDialogStore.getState().open({ kind: 'about' })
    render(<DialogsOverlay {...props} />)

    const dialog = screen.getByRole('dialog')
    const forwardTab = new KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true })
    const backwardTab = new KeyboardEvent('keydown', {
      key: 'Tab',
      shiftKey: true,
      bubbles: true,
      cancelable: true,
    })
    dialog.dispatchEvent(forwardTab)
    dialog.dispatchEvent(backwardTab)

    expect(forwardTab.defaultPrevented).toBe(true)
    expect(backwardTab.defaultPrevented).toBe(true)
  })
})
