import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { AudioEngine } from './AudioEngine'
import type { TrackState } from '../types/audio'

class FakeAudioParam {
  value = 1
  cancelScheduledValues = vi.fn()
  setTargetAtTime = vi.fn((target: number) => {
    this.value = target
  })
}

class FakeGainNode {
  gain = new FakeAudioParam()
  connect = vi.fn(() => this)
  disconnect = vi.fn()
}

class FakePannerNode {
  pan = new FakeAudioParam()
  connect = vi.fn(() => this)
  disconnect = vi.fn()
}

class FakeBufferSourceNode {
  buffer: AudioBuffer | null = null
  loop = false
  loopStart = 0
  loopEnd = 0
  onended: (() => void) | null = null
  connect = vi.fn()
  disconnect = vi.fn()
  start = vi.fn((_when?: number, offset = 0) => {
    if (offset < 0) throw new RangeError('The offset provided is less than the minimum bound (0).')
  })
  stop = vi.fn()
}

class FakeAudioContext {
  currentTime = 0
  destination = {}
  createdGains: FakeGainNode[] = []
  createdPanners: FakePannerNode[] = []
  createdSources: FakeBufferSourceNode[] = []

  resume = vi.fn(async () => {})
  close = vi.fn(async () => {})

  createGain() {
    const node = new FakeGainNode()
    this.createdGains.push(node)
    return node as unknown as GainNode
  }

  createStereoPanner() {
    const node = new FakePannerNode()
    this.createdPanners.push(node)
    return node as unknown as StereoPannerNode
  }

  createBufferSource() {
    const node = new FakeBufferSourceNode()
    this.createdSources.push(node)
    return node as unknown as AudioBufferSourceNode
  }
}

function makeTrack(id: string, duration = 120): TrackState {
  const sampleRate = 44_100
  return {
    id,
    name: id,
    buffer: { duration, length: duration * sampleRate, sampleRate } as AudioBuffer,
    volume: 0.85,
    pan: 0,
    muted: false,
    soloed: false,
  }
}

describe('AudioEngine', () => {
  let latestContext: FakeAudioContext

  beforeEach(() => {
    latestContext = new FakeAudioContext()
    vi.stubGlobal(
      'AudioContext',
      vi.fn(function () {
        return latestContext
      }),
    )
  })

  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('never reports a negative position during the 80ms scheduling lookahead and can pause/resume safely', () => {
    const engine = new AudioEngine()
    engine.load([makeTrack('vocals', 120)])

    engine.play(0)
    // Still inside the 80ms lookahead window: position must clamp at 0.
    expect(engine.position).toBe(0)

    engine.pause()
    expect(engine.position).toBe(0)

    // Re-playing immediately must not pass a negative offset to source.start().
    expect(() => engine.play()).not.toThrow()
    expect(latestContext.createdSources.at(-1)?.start).toHaveBeenCalledWith(0.08, 0)
  })

  it('disconnects previous channel nodes on reload and clears tracks on unload/destroy', () => {
    const engine = new AudioEngine()
    engine.load([makeTrack('vocals', 60)])
    const firstChannelGain = latestContext.createdGains[1]
    const firstChannelPanner = latestContext.createdPanners[0]

    engine.load([makeTrack('drums', 60)])
    expect(firstChannelGain?.disconnect).toHaveBeenCalled()
    expect(firstChannelPanner?.disconnect).toHaveBeenCalled()

    engine.unload()
    expect(engine.duration).toBe(0)
    // Play after unload is a safe no-op rather than crashing on missing channels.
    expect(() => engine.play()).not.toThrow()
    expect(engine.isPlaying).toBe(false)
  })

  it('stops cleanly when all sources finish even if currentTime is slightly below duration', () => {
    const engine = new AudioEngine()
    engine.load([makeTrack('vocals', 10), makeTrack('drums', 10)])
    engine.play(0)
    // Simulate slight render-quantum rounding below duration.
    latestContext.currentTime = 10.075

    const [first, second] = latestContext.createdSources
    first?.onended?.()
    expect(engine.isPlaying).toBe(true)

    second?.onended?.()
    expect(engine.isPlaying).toBe(false)
    expect(engine.position).toBe(0)
  })
})
