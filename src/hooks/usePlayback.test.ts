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
    unload: vi.fn(),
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

  it('ignores stale song-load completions when the user switches songs mid-decode', async () => {
    let resolveFirst!: (buffer: AudioBuffer) => void
    const firstBuffer = new Promise<AudioBuffer>((resolve) => {
      resolveFirst = resolve
    })
    const secondBuffer = { duration: 90 } as AudioBuffer

    const engine = makeEngine()
    engine.decode = vi
      .fn()
      .mockImplementationOnce(() => firstBuffer)
      .mockImplementationOnce(async () => secondBuffer)

    const songA: Song = { name: 'song-a', stems: ['vocals'] }
    const songB: Song = { name: 'song-b', stems: ['vocals'] }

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

    let firstPromise!: Promise<void>
    await act(async () => {
      firstPromise = result.current.selectSong(songA)
      await result.current.selectSong(songB)
    })

    expect(result.current.activeSong).toBe('song-b')

    await act(async () => {
      resolveFirst({ duration: 120 } as AudioBuffer)
      await firstPromise
    })

    // Song A resolving late must not hijack activeSong or reload the engine.
    expect(result.current.activeSong).toBe('song-b')
    expect(engine.load).toHaveBeenCalledTimes(1)
  })
})
