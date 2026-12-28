type PendingWorkerRequest =
  | {
      kind: 'decode'
      resolve: (value: DecodedAudio) => void
      reject: (reason: Error) => void
    }
  | {
      kind: 'peaks'
      resolve: (value: { min: number; max: number }[]) => void
      reject: (reason: Error) => void
    }

let worker: Worker | null = null
let nextId = 1
const pendingRequests = new Map<number, PendingWorkerRequest>()

function resetWorkerWithError(message: string) {
  const instance = worker
  worker = null
  if (instance) {
    try {
      instance.terminate?.()
    } catch {
      // Ignore termination errors on already-dead workers.
    }
  }
  const error = new Error(message)
  const requests = [...pendingRequests.values()]
  pendingRequests.clear()
  for (const request of requests) request.reject(error)
}

function getWorker(): Worker {
  if (!worker) {
    const instance = new Worker(new URL('./audio.worker.ts', import.meta.url), { type: 'module' })
    instance.addEventListener('message', (event: MessageEvent) => {
      const data = event.data as Record<string, unknown> | undefined
      const id = typeof data?.id === 'number' ? data.id : undefined
      if (id === undefined) return
      const pending = pendingRequests.get(id)
      if (!pending) return
      pendingRequests.delete(id)
      if (pending.kind === 'decode') {
        if (data?.type === 'decoded') {
          pending.resolve({
            sampleRate: data.sampleRate as number,
            numberOfChannels: data.numberOfChannels as number,
            duration: data.duration as number,
            channels: data.channels as Float32Array[],
          })
        } else if (data?.type === 'decode-on-main') {
          // The worker handed the buffer back: WebKit lacks OfflineAudioContext there.
          decodeOnMainThread(data.buffer as ArrayBuffer).then(pending.resolve, (reason) =>
            pending.reject(reason instanceof Error ? reason : new Error(String(reason))),
          )
        } else {
          pending.reject(new Error(typeof data?.error === 'string' ? data.error : 'Audio decoding failed.'))
        }
      } else if (data?.type === 'peaks') {
        pending.resolve(data.peaks as { min: number; max: number }[])
      } else {
        pending.reject(new Error(typeof data?.error === 'string' ? data.error : 'Peak generation failed.'))
      }
    })
    const onWorkerFailure = (event: Event) => {
      // Ignore synthetic mocks that dispatch valid message payloads to every listener.
      const maybeData = (event as MessageEvent).data as Record<string, unknown> | undefined
      if (maybeData && typeof maybeData === 'object' && typeof maybeData.id === 'number') return
      const message =
        event instanceof ErrorEvent && event.message ? event.message : 'Audio worker terminated unexpectedly.'
      resetWorkerWithError(message)
    }
    instance.addEventListener('error', onWorkerFailure)
    instance.addEventListener('messageerror', onWorkerFailure)
    worker = instance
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
    pendingRequests.set(id, { kind: 'decode', resolve, reject })
    try {
      // Transfer the ArrayBuffer directly to the worker to avoid cloning
      // the entire file into memory.
      instance.postMessage({ type: 'decode', id, buffer: arrayBuffer }, [arrayBuffer])
    } catch (reason) {
      pendingRequests.delete(id)
      reject(reason instanceof Error ? reason : new Error(String(reason)))
    }
  })
}

export function computePeaksInWorker(
  channels: Float32Array[],
  columns: number,
): Promise<{ min: number; max: number }[]> {
  return new Promise((resolve, reject) => {
    const id = nextId++
    const instance = getWorker()
    pendingRequests.set(id, { kind: 'peaks', resolve, reject })
    // Copy into fresh ArrayBuffers and transfer ownership to the worker. This
    // avoids SharedArrayBuffer, which needs cross-origin isolation headers that
    // Tauri's custom asset protocol does not provide.
    const transferred = channels.map((channel) => {
      const copy = new Float32Array(channel.length)
      copy.set(channel)
      return copy
    })
    try {
      instance.postMessage(
        { type: 'peaks', id, channels: transferred, columns },
        transferred.map((channel) => channel.buffer),
      )
    } catch (reason) {
      pendingRequests.delete(id)
      reject(reason instanceof Error ? reason : new Error(String(reason)))
    }
  })
}
