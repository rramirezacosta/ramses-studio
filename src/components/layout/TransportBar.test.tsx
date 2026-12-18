import { fireEvent, render, screen } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { useSettingsStore } from '../../store/useSettingsStore'
import { useTransportStore } from '../../store/useTransportStore'
import { TransportBar } from './TransportBar'

describe('TransportBar', () => {
  beforeEach(() => {
    useSettingsStore.setState({ language: 'en' })
    useTransportStore.setState({ duration: 120, isPlaying: false, masterVolume: 1 })
    vi.clearAllMocks()
  })

  it('gives Stop and Return to start distinct labels and actions', () => {
    const onStop = vi.fn()
    const onSeek = vi.fn()

    render(
      <TransportBar
        looping={false}
        exportingMix={false}
        exportingStems={false}
        exportPopupOpen={false}
        onPlayPause={vi.fn()}
        onStop={onStop}
        onSeek={onSeek}
        onMasterVolume={vi.fn()}
        onToggleLoop={vi.fn()}
        onToggleExportPopup={vi.fn()}
      />,
    )

    const stopButton = screen.getByRole('button', { name: 'Stop' })
    const returnButton = screen.getByRole('button', { name: 'Return to start' })

    expect(stopButton).toHaveAttribute('title', 'Stop')
    expect(returnButton).toHaveAttribute('title', 'Return to start')

    fireEvent.click(stopButton)
    fireEvent.click(returnButton)

    expect(onStop).toHaveBeenCalledOnce()
    expect(onSeek).toHaveBeenCalledWith(0)
  })
})
