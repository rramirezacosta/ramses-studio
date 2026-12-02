let worker: Worker | null = null
let nextId = 1

function getWorker(): Worker {
  if (!worker) {
    worker = new Worker(new URL('./audio.worker.ts', import.meta.url), { type: 'module' })
  }
  return worker
}

export interface DecodedAudio {
  sampleRate: number
  numberOfChannels: number
  duration: number
  channels: Float32Array[]
}

let fallbackContext: AudioContext | undefined

/** Decode on the main thread when workers cannot provide OfflineAudioContext. */
function decodeOnMainThread(buffer: ArrayBuffer): Promise<DecodedAudio> {
  const ContextClass =
    window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext
  if (!ContextClass) return Promise.reject(new Error('Audio decoding is not supported in this webview.'))
  fallbackContext ??= new ContextClass()
  return fallbackContext.decodeAudioData(buffer).then((audioBuffer) => {
    const channels: Float32Array[] = []
    for (let index = 0; index < audioBuffer.numberOfChannels; index += 1) {
      channels.push(audioBuffer.getChannelData(index).slice())
    }
    return {
      sampleRate: audioBuffer.sampleRate,
      numberOfChannels: audioBuffer.numberOfChannels,
      duration: audioBuffer.duration,
      channels,
    }
  })
}

export function decodeAudioInWorker(arrayBuffer: ArrayBuffer): Promise<DecodedAudio> {
  return new Promise<DecodedAudio>((resolve, reject) => {
    const id = nextId++
    const instance = getWorker()
    const handler = (event: MessageEvent) => {
      if (event.data?.id !== id) return
      instance.removeEventListener('message', handler)
      if (event.data.type === 'decoded') {
        resolve({
          sampleRate: event.data.sampleRate,
          numberOfChannels: event.data.numberOfChannels,
          duration: event.data.duration,
          channels: event.data.channels,
        })
      } else if (event.data.type === 'decode-on-main') {
        // The worker handed the buffer back: WebKit lacks OfflineAudioContext there.
        decodeOnMainThread(event.data.buffer as ArrayBuffer).then(resolve, reject)
      } else {
        reject(new Error(event.data.error ?? 'Audio decoding failed.'))
      }
    }
    instance.addEventListener('message', handler)
    // Transfer the ArrayBuffer directly to the worker to avoid cloning
    // the entire file into memory.
    instance.postMessage({ type: 'decode', id, buffer: arrayBuffer }, [arrayBuffer])
  })
}

export function computePeaksInWorker(
  channels: Float32Array[],
  columns: number,
): Promise<{ min: number; max: number }[]> {
  return new Promise((resolve, reject) => {
    const id = nextId++
    const instance = getWorker()
    const handler = (event: MessageEvent) => {
      if (event.data?.id !== id) return
      instance.removeEventListener('message', handler)
      if (event.data.type === 'peaks') {
        resolve(event.data.peaks)
      } else {
        reject(new Error(event.data.error ?? 'Peak generation failed.'))
      }
    }
    instance.addEventListener('message', handler)
    // Copy into fresh ArrayBuffers and transfer ownership to the worker. This
    // avoids SharedArrayBuffer, which needs cross-origin isolation headers that
    // Tauri's custom asset protocol does not provide.
    const transferred = channels.map((channel) => {
      const copy = new Float32Array(channel.length)
      copy.set(channel)
      return copy
    })
    instance.postMessage(
      { type: 'peaks', id, channels: transferred, columns },
      transferred.map((channel) => channel.buffer),
    )
  })
}
