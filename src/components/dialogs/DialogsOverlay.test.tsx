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

  it('closes on the native cancel (Escape) event', () => {
    useDialogStore.getState().open({ kind: 'about' })
    render(<DialogsOverlay {...props} />)

    const dialog = screen.getByRole('dialog')
    fireEvent(dialog, new Event('cancel'))
    expect(useDialogStore.getState().dialog).toBeUndefined()
  })
})
