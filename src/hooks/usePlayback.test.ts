import { act, renderHook } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { AudioEngine } from '../audio/AudioEngine'
import { savePracticeState } from '../store/practice'
import type { Song } from '../types/audio'
import { usePlayback } from './usePlayback'

const song: Song = {
  name: 'Artist - Song',
  stems: ['drums.wav'],
}

function makeEngine() {
  return {
    duration: 120,
    isPlaying: false,
    position: 0,
    stop: vi.fn(),
    decode: vi.fn().mockResolvedValue({ duration: 120 } as AudioBuffer),
    load: vi.fn(),
    setMasterVolume: vi.fn(),
    setLoopRange: vi.fn(),
  } as unknown as AudioEngine
}

describe('usePlayback', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('does not enable engine looping when a saved loop range has looping disabled', async () => {
    await savePracticeState(song.name, {
      tracks: {},
      loopRange: [10, 30],
      looping: false,
    })

    const engine = makeEngine()
    const { result } = renderHook(() =>
      usePlayback({
        engine,
        library: {
          getStemBuffer: vi.fn().mockResolvedValue(new ArrayBuffer(8)),
          touchSong: vi.fn().mockResolvedValue(undefined),
          deleteStem: vi.fn().mockResolvedValue(undefined),
        },
        setTransport: vi.fn(),
        setError: vi.fn(),
        setNotice: vi.fn(),
        confirm: vi.fn(),
        t: ((key: string) => key) as never,
      }),
    )

    await act(async () => {
      await result.current.selectSong(song)
    })

    expect(result.current.loopRange).toEqual([10, 30])
    expect(result.current.looping).toBe(false)
    expect(engine.setLoopRange).toHaveBeenCalledTimes(1)
    expect(engine.setLoopRange).toHaveBeenCalledWith()
  })

  it('enables engine looping when a saved loop range has looping enabled', async () => {
    await savePracticeState(song.name, {
      tracks: {},
      loopRange: [10, 30],
      looping: true,
    })

    const engine = makeEngine()
    const { result } = renderHook(() =>
      usePlayback({
        engine,
        library: {
          getStemBuffer: vi.fn().mockResolvedValue(new ArrayBuffer(8)),
          touchSong: vi.fn().mockResolvedValue(undefined),
          deleteStem: vi.fn().mockResolvedValue(undefined),
        },
        setTransport: vi.fn(),
        setError: vi.fn(),
        setNotice: vi.fn(),
        confirm: vi.fn(),
        t: ((key: string) => key) as never,
      }),
    )

    await act(async () => {
      await result.current.selectSong(song)
    })

    expect(result.current.loopRange).toEqual([10, 30])
    expect(result.current.looping).toBe(true)
    expect(engine.setLoopRange).toHaveBeenLastCalledWith({ start: 10, end: 30 })
  })
})
