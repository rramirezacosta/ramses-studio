import { decodeAudioInWorker } from '../../../audio/decodeAudio'
import type { StereoAudio } from '../types.js'

/**
 * Decode any format supported by the host webview into flat stereo Float32 PCM.
 * Delegates to the shared worker-based decoder used by the audio engine.
 */
export async function decodeAudio(
  input: Uint8Array | ArrayBuffer,
  signal?: AbortSignal,
): Promise<StereoAudio> {
  if (signal?.aborted) throw new DOMException('Decoding aborted.', 'AbortError')

  // The worker decoder transfers its input, so never hand it the caller's buffer:
  // App.tsx reuses that buffer afterwards for embedded cover art.
  const bytes = input instanceof Uint8Array ? input.slice() : new Uint8Array(input.slice(0))
  const decoded = await decodeAudioInWorker(bytes.buffer as ArrayBuffer)
  if (signal?.aborted) throw new DOMException('Decoding aborted.', 'AbortError')

  return {
    left: decoded.channels[0],
    right: decoded.channels[1] ?? decoded.channels[0],
    sampleRate: decoded.sampleRate,
  }
}
