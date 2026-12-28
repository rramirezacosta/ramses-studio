import { afterEach, describe, expect, it, vi } from 'vitest'

describe('audio worker decoding', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
    vi.resetModules()
  })

  it('uses a stereo decode context and returns both decoded channels', async () => {
    const left = new Float32Array([0.25, -0.5])
    const right = new Float32Array([-0.75, 1])
    const audioBuffer = {
      numberOfChannels: 2,
      sampleRate: 44_100,
      duration: 2 / 44_100,
      getChannelData: (index: number) => (index === 0 ? left : right),
    }
    const contextArguments: number[] = []
    const postMessage = vi.fn()

    class MockOfflineAudioContext {
      constructor(...args: number[]) {
        contextArguments.push(...args)
      }

      decodeAudioData = vi.fn(async () => audioBuffer as unknown as AudioBuffer)
    }

    const scope = { onmessage: null as ((event: MessageEvent) => void) | null, postMessage }
    vi.stubGlobal('self', scope)
    vi.stubGlobal('OfflineAudioContext', MockOfflineAudioContext)
    vi.resetModules()
    await import('./audio.worker')

    await scope.onmessage?.({
      data: { type: 'decode', id: 1, buffer: new ArrayBuffer(0) },
    } as MessageEvent)

    expect(contextArguments).toEqual([2, 1, 44_100])
    expect(postMessage).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'decoded',
        id: 1,
        numberOfChannels: 2,
        channels: [expect.any(Float32Array), expect.any(Float32Array)],
      }),
      expect.any(Array),
    )
    const message = postMessage.mock.calls[0]?.[0] as { channels: Float32Array[] }
    expect(message.channels.map((channel) => Array.from(channel))).toEqual([
      [0.25, -0.5],
      [-0.75, 1],
    ])
  })
})
