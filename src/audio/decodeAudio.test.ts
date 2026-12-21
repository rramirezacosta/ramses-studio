import { afterEach, describe, expect, it, vi } from 'vitest'

function installFallbackWorker() {
  class MockWorker {
    private listeners = new Set<(event: MessageEvent) => void>()

    addEventListener(_type: string, listener: (event: MessageEvent) => void) {
      this.listeners.add(listener)
    }

    removeEventListener(_type: string, listener: (event: MessageEvent) => void) {
      this.listeners.delete(listener)
    }

    postMessage(message: { type: string; id: number; buffer: ArrayBuffer }) {
      if (message.type === 'decode') {
        queueMicrotask(() => {
          const event = {
            data: { type: 'decode-on-main', id: message.id, buffer: message.buffer },
          } as MessageEvent
          this.listeners.forEach((listener) => listener(event))
        })
      }
    }
  }

  vi.stubGlobal('Worker', MockWorker)
}

describe('decodeAudioInWorker main-thread fallback', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
    vi.resetModules()
  })

  it('decodes at 44100 Hz with OfflineAudioContext instead of inheriting the OS device rate', async () => {
    installFallbackWorker()

    const left = new Float32Array([0.1, -0.2])
    const right = new Float32Array([0.3, -0.4])
    const offlineArgs: number[][] = []

    class MockOfflineAudioContext {
      constructor(...args: number[]) {
        offlineArgs.push(args)
      }

      decodeAudioData = vi.fn(async () => ({
        numberOfChannels: 2,
        sampleRate: 44_100,
        duration: 2 / 44_100,
        getChannelData: (index: number) => (index === 0 ? left : right),
      }))
    }

    const AudioContextSpy = vi.fn()
    vi.stubGlobal('OfflineAudioContext', MockOfflineAudioContext)
    vi.stubGlobal('AudioContext', AudioContextSpy)

    const { decodeAudioInWorker } = await import('./decodeAudio')
    const decoded = await decodeAudioInWorker(new ArrayBuffer(8))

    expect(offlineArgs).toEqual([[2, 1, 44_100]])
    expect(AudioContextSpy).not.toHaveBeenCalled()
    expect(decoded.sampleRate).toBe(44_100)
    expect(decoded.numberOfChannels).toBe(2)
    expect(decoded.channels.map((channel) => Array.from(channel))).toEqual([Array.from(left), Array.from(right)])
  })

  it('resamples to 44100 Hz when decodeAudioData returns a different sample rate', async () => {
    installFallbackWorker()

    const resampledLeft = new Float32Array([0.5, -0.5])
    const resampledRight = new Float32Array([-0.25, 0.25])
    const offlineArgs: number[][] = []
    const start = vi.fn()
    const connect = vi.fn()

    class MockOfflineAudioContext {
      destination = {}

      constructor(...args: number[]) {
        offlineArgs.push(args)
      }

      decodeAudioData = vi.fn(async () => ({
        numberOfChannels: 2,
        sampleRate: 48_000,
        duration: 0.5,
        getChannelData: () => new Float32Array(24_000),
      }))

      createBufferSource = vi.fn(() => ({
        buffer: null as unknown,
        connect,
        start,
      }))

      startRendering = vi.fn(async () => ({
        numberOfChannels: 2,
        sampleRate: 44_100,
        duration: 0.5,
        getChannelData: (index: number) => (index === 0 ? resampledLeft : resampledRight),
      }))
    }

    vi.stubGlobal('OfflineAudioContext', MockOfflineAudioContext)

    const { decodeAudioInWorker } = await import('./decodeAudio')
    const decoded = await decodeAudioInWorker(new ArrayBuffer(8))

    expect(offlineArgs).toEqual([
      [2, 1, 44_100],
      [2, 22_050, 44_100],
    ])
    expect(connect).toHaveBeenCalled()
    expect(start).toHaveBeenCalledWith(0)
    expect(decoded.sampleRate).toBe(44_100)
    expect(decoded.channels.map((channel) => Array.from(channel))).toEqual([
      Array.from(resampledLeft),
      Array.from(resampledRight),
    ])
  })

  it('requests 44100 Hz when falling back to AudioContext without OfflineAudioContext', async () => {
    installFallbackWorker()

    const contextOptions: Array<AudioContextOptions | undefined> = []

    class MockAudioContext {
      constructor(options?: AudioContextOptions) {
        contextOptions.push(options)
      }

      decodeAudioData = vi.fn(async () => ({
        numberOfChannels: 2,
        sampleRate: 44_100,
        duration: 1 / 44_100,
        getChannelData: () => new Float32Array([0.5]),
      }))
    }

    vi.stubGlobal('OfflineAudioContext', undefined)
    vi.stubGlobal('AudioContext', MockAudioContext)

    const { decodeAudioInWorker } = await import('./decodeAudio')
    const decoded = await decodeAudioInWorker(new ArrayBuffer(8))

    expect(contextOptions).toEqual([{ sampleRate: 44_100 }])
    expect(decoded.sampleRate).toBe(44_100)
  })
})
