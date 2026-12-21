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

const TARGET_SAMPLE_RATE = 44_100

let fallbackContext: AudioContext | undefined

function getOfflineAudioContextClass(): typeof OfflineAudioContext | undefined {
  return (
    window.OfflineAudioContext ??
    (window as unknown as { webkitOfflineAudioContext?: typeof OfflineAudioContext }).webkitOfflineAudioContext
  )
}

async function resampleToTargetRate(
  audioBuffer: AudioBuffer,
  OfflineContextClass: typeof OfflineAudioContext | undefined,
): Promise<AudioBuffer> {
  if (audioBuffer.sampleRate === TARGET_SAMPLE_RATE || !OfflineContextClass) return audioBuffer
  const length = Math.max(1, Math.ceil(audioBuffer.duration * TARGET_SAMPLE_RATE))
  const offline = new OfflineContextClass(audioBuffer.numberOfChannels, length, TARGET_SAMPLE_RATE)
  const source = offline.createBufferSource()
  source.buffer = audioBuffer
  source.connect(offline.destination)
  source.start(0)
  return offline.startRendering()
}

/** Decode on the main thread when workers cannot provide OfflineAudioContext. */
async function decodeOnMainThread(buffer: ArrayBuffer): Promise<DecodedAudio> {
  const OfflineContextClass = getOfflineAudioContextClass()
  let audioBuffer: AudioBuffer
  if (OfflineContextClass) {
    // Use an OfflineAudioContext pinned to 44.1 kHz so decoding never inherits a
    // 48 kHz OS output device (common on Windows) and doesn't open audio hardware.
    const context = new OfflineContextClass(2, 1, TARGET_SAMPLE_RATE)
    audioBuffer = await context.decodeAudioData(buffer)
  } else {
    const ContextClass =
      window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext
    if (!ContextClass) throw new Error('Audio decoding is not supported in this webview.')
    fallbackContext ??= new ContextClass({ sampleRate: TARGET_SAMPLE_RATE })
    audioBuffer = await fallbackContext.decodeAudioData(buffer)
  }

  const normalized = await resampleToTargetRate(audioBuffer, OfflineContextClass)
  const channels: Float32Array[] = []
  for (let index = 0; index < normalized.numberOfChannels; index += 1) {
    channels.push(normalized.getChannelData(index).slice())
  }
  return {
    sampleRate: normalized.sampleRate,
    numberOfChannels: normalized.numberOfChannels,
    duration: normalized.duration,
    channels,
  }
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
