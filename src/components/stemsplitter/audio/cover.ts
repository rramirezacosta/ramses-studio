import { parseBuffer, selectCover } from 'music-metadata'

const SIZE = 300
const JPEG_QUALITY = 0.7

function checkAborted(signal?: AbortSignal): void {
  if (signal?.aborted) throw new DOMException('Cover art aborted.', 'AbortError')
}

function detectImageType(bytes: Uint8Array): string | null {
  if (bytes.length < 12) return null
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return 'image/jpeg'
  if (bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) return 'image/png'
  if (bytes[0] === 0x47 && bytes[1] === 0x49 && bytes[2] === 0x46) return 'image/gif'
  if (
    bytes[0] === 0x52 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x46 &&
    bytes[8] === 0x57 &&
    bytes[9] === 0x45 &&
    bytes[10] === 0x42 &&
    bytes[11] === 0x50
  )
    return 'image/webp'
  return null
}

/** Square-crop to 300x300 and write a JPEG. */
async function toJpeg(bytes: Uint8Array, mimeType: string, signal?: AbortSignal): Promise<Uint8Array | null> {
  checkAborted(signal)
  let bitmap: ImageBitmap
  try {
    bitmap = await createImageBitmap(new Blob([bytes.slice()], { type: mimeType }))
  } catch {
    return null
  }
  try {
    checkAborted(signal)
    if (bitmap.width <= 0 || bitmap.height <= 0) return null
    const canvas = document.createElement('canvas')
    canvas.width = SIZE
    canvas.height = SIZE
    const context = canvas.getContext('2d')
    if (!context) return null
    const scale = Math.max(SIZE / bitmap.width, SIZE / bitmap.height)
    const width = bitmap.width * scale
    const height = bitmap.height * scale
    context.drawImage(bitmap, (SIZE - width) / 2, (SIZE - height) / 2, width, height)
    const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/jpeg', JPEG_QUALITY))
    if (!blob) return null
    return new Uint8Array(await blob.arrayBuffer())
  } finally {
    bitmap.close()
  }
}

/** Produce a square 300x300 JPEG from an image or from embedded media art. */
export async function createCoverArt(
  input: Uint8Array | ArrayBuffer,
  signal?: AbortSignal,
): Promise<Uint8Array | null> {
  checkAborted(signal)
  const bytes = input instanceof Uint8Array ? input : new Uint8Array(input)
  const imageType = detectImageType(bytes)
  if (imageType) return toJpeg(bytes, imageType, signal)

  try {
    const metadata = await parseBuffer(bytes)
    const picture = selectCover(metadata.common.picture)
    if (!picture) return null
    return await toJpeg(picture.data, picture.format || 'image/jpeg', signal)
  } catch {
    return null
  }
}
