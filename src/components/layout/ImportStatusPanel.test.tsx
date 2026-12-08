import { beforeEach, describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { useSettingsStore } from '../../store/useSettingsStore'
import { ImportStatusPanel } from './ImportStatusPanel'

const actions = {
  onCancel: vi.fn(),
  onRetry: vi.fn(),
  onChooseLocalFile: vi.fn(),
  onDismiss: vi.fn(),
}

describe('ImportStatusPanel', () => {
  beforeEach(() => {
    useSettingsStore.setState({ language: 'en' })
    vi.clearAllMocks()
  })

  it('shows the current stage and progress and allows cancellation', () => {
    render(<ImportStatusPanel importing cancelling={false} progress={0.35} stage="Downloading audio…" {...actions} />)

    expect(screen.getByText('Downloading audio…')).toBeInTheDocument()
    expect(screen.getByRole('progressbar')).toHaveAttribute('aria-valuenow', '35')
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
    expect(actions.onCancel).toHaveBeenCalledOnce()
  })

  it('offers retry, local-file recovery, and copyable technical details on YouTube failure', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined)
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } })
    render(
      <ImportStatusPanel
        importing={false}
        cancelling={false}
        failure={{
          message: 'YouTube audio could not be downloaded. Try again or choose a local file.',
          details: 'HTTP 403 Forbidden',
          retryable: true,
        }}
        {...actions}
      />,
    )

    fireEvent.click(screen.getByRole('button', { name: 'Retry' }))
    fireEvent.click(screen.getByRole('button', { name: 'Choose local file' }))
    expect(actions.onRetry).toHaveBeenCalledOnce()
    expect(actions.onChooseLocalFile).toHaveBeenCalledOnce()

    fireEvent.click(screen.getByText('Technical details'))
    expect(screen.getByText('HTTP 403 Forbidden')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Copy' }))
    await waitFor(() => expect(writeText).toHaveBeenCalledWith('HTTP 403 Forbidden'))

    fireEvent.click(screen.getByRole('button', { name: 'Close' }))
    expect(actions.onDismiss).toHaveBeenCalledOnce()
  })
})
