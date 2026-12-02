import { Mp3Encoder } from '@breezystack/lamejs'

interface EncodeRequest {
  wav: ArrayBuffer
  kbps: number
}

type EncodeResponse = { ok: true; mp3: ArrayBuffer } | { ok: false; error: string }

// The project's tsconfig includes DOM but not WebWorker lib types, so narrow `self` locally.
const scope = self as unknown as {
  onmessage: ((event: MessageEvent<EncodeRequest>) => void) | null
  postMessage: (message: EncodeResponse, transfer?: Transferable[]) => void
}

const SUPPORTED_RATES = [8_000, 11_025, 12_000, 16_000, 22_050, 24_000, 32_000, 44_100, 48_000]

function ascii(view: DataView, offset: number, length: number): string {
  let result = ''
  for (let i = 0; i < length; i += 1) result += String.fromCharCode(view.getUint8(offset + i))
  return result
}

function readWavPcm(bytes: Uint8Array): { left: Int16Array; right: Int16Array; sampleRate: number } {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  if (view.byteLength < 44) throw new Error('Invalid WAV file.')
  if (ascii(view, 0, 4) !== 'RIFF' || ascii(view, 8, 4) !== 'WAVE') throw new Error('Unsupported WAV container.')

  let offset = 12
  let format = 0
  let channels = 0
  let sampleRate = 0
  let bitsPerSample = 0
  let dataOffset = 0
  let dataLength = 0
  while (offset + 8 <= view.byteLength) {
    const id = ascii(view, offset, 4)
    const length = view.getUint32(offset + 4, true)
    const start = offset + 8
    if (id === 'fmt ') {
      format = view.getUint16(start, true)
      channels = view.getUint16(start + 2, true)
      sampleRate = view.getUint32(start + 4, true)
      bitsPerSample = view.getUint16(start + 14, true)
    } else if (id === 'data') {
      dataOffset = start
      dataLength = Math.min(length, view.byteLength - start)
    }
    offset = start + length + (length & 1)
  }
  if (!dataOffset || !dataLength || !SUPPORTED_RATES.includes(sampleRate)) throw new Error('Unsupported WAV format.')
  if (format !== 1 || bitsPerSample !== 16) throw new Error('Only 16-bit PCM WAV can be encoded.')

  const frames = Math.floor(dataLength / (channels * 2))
  const left = new Int16Array(frames)
  const right = new Int16Array(frames)
  for (let frame = 0; frame < frames; frame += 1) {
    const position = dataOffset + frame * channels * 2
    left[frame] = view.getInt16(position, true)
    right[frame] = channels === 2 ? view.getInt16(position + 2, true) : (left[frame] ?? 0)
  }
  return { left, right, sampleRate }
}

scope.onmessage = (event) => {
  try {
    const { wav, kbps } = event.data
    const pcm = readWavPcm(new Uint8Array(wav))
    const encoder = new Mp3Encoder(2, pcm.sampleRate, kbps)
    const chunks: Uint8Array[] = []
    const block = 1152
    for (let offset = 0; offset < pcm.left.length; offset += block) {
      const encoded = encoder.encodeBuffer(
        pcm.left.subarray(offset, offset + block),
        pcm.right.subarray(offset, offset + block),
      )
      if (encoded.length > 0) chunks.push(encoded)
    }
    const tail = encoder.flush()
    if (tail.length > 0) chunks.push(tail)

    const size = chunks.reduce((total, chunk) => total + chunk.length, 0)
    const mp3 = new Uint8Array(size)
    let offset = 0
    for (const chunk of chunks) {
      mp3.set(chunk, offset)
      offset += chunk.length
    }
    scope.postMessage({ ok: true, mp3: mp3.buffer }, [mp3.buffer])
  } catch (error) {
    scope.postMessage({ ok: false, error: error instanceof Error ? error.message : String(error) })
  }
}
