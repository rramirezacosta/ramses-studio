const DEFAULT_KBPS = 192

type WorkerResponse = { ok: true; mp3: ArrayBuffer } | { ok: false; error: string }

/** Encode a 16-bit stereo WAV to MP3 off the main thread. */
export async function encodeMp3(
  wav: Uint8Array | ArrayBuffer,
  signal?: AbortSignal,
): Promise<Uint8Array> {
  if (signal?.aborted) throw new DOMException('Encoding aborted.', 'AbortError')

  const worker = new Worker(new URL('./mp3.worker.ts', import.meta.url), { type: 'module' })
  let removeAbortListener: (() => void) | undefined
  try {
    const mp3 = await new Promise<ArrayBuffer>((resolve, reject) => {
      const handleAbort = () => {
        worker.terminate()
        reject(new DOMException('Encoding aborted.', 'AbortError'))
      }
      signal?.addEventListener('abort', handleAbort, { once: true })
      removeAbortListener = () => signal?.removeEventListener('abort', handleAbort)

      worker.onmessage = (event: MessageEvent<WorkerResponse>) => {
        if (event.data.ok) resolve(event.data.mp3)
        else reject(new Error(event.data.error))
      }
      worker.onerror = (event) => reject(new Error(event.message || 'MP3 encoder worker failed.'))

      const bytes = wav instanceof Uint8Array ? wav.slice() : new Uint8Array(wav.slice(0))
      worker.postMessage({ wav: bytes.buffer, kbps: DEFAULT_KBPS }, [bytes.buffer])
    })
    return new Uint8Array(mp3)
  } finally {
    removeAbortListener?.()
    worker.terminate()
  }
}
