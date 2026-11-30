import { createHash } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { mkdir, open, rename, stat, unlink, type FileHandle } from 'node:fs/promises'
import { homedir } from 'node:os'
import { basename, join } from 'node:path'

/** Immutable git revision of the published ONNX export. */
export const MODEL_REVISION = '52c122c298c21fb0c74e7f04fe6e5d9c1f6dceef'
/** SHA-256 of htdemucs_6s.onnx at that revision (the LFS object id). */
export const MODEL_SHA256 = '48f8e84945579f8ab340e083339e9221e03785dbe733a52c388200b6d3ca779a'
export const MODEL_BYTES = 258_159_781
export const MODEL_SOURCE = 'https://huggingface.co/StemSplitio/htdemucs-6s-onnx'
export const MODEL_URL = `${MODEL_SOURCE}/resolve/${MODEL_REVISION}/htdemucs_6s.onnx?download=true`

export interface DownloadOptions {
  url: string
  sha256?: string
  expectedBytes?: number
  cacheDir?: string
  signal?: AbortSignal
  onProgress?: (downloaded: number, total: number) => void
}

/** Download a model into a local cache, verifying it before publishing it. */
export async function downloadModel({
  url,
  sha256,
  expectedBytes,
  cacheDir = join(homedir(), '.cache', 'ramses-studio', 'models'),
  signal,
  onProgress,
}: DownloadOptions): Promise<string> {
  await mkdir(cacheDir, { recursive: true })
  const target = join(cacheDir, basename(new URL(url).pathname) || 'model.onnx')
  if (await isValid(target, sha256, expectedBytes)) return target

  const response = await fetch(url, { signal })
  if (!response.ok) throw new Error(`Model download failed: ${response.status} ${response.statusText}`)
  const total = Number(response.headers.get('content-length')) || expectedBytes || 0
  if (!response.body) throw new Error('Model download returned no body.')

  const temporary = `${target}.${process.pid}.tmp`
  await unlink(temporary).catch(() => undefined)
  const handle = await open(temporary, 'w')
  const hash = createHash('sha256')
  let downloaded = 0
  try {
    const reader = response.body.getReader()
    for (;;) {
      if (signal?.aborted) throw new DOMException('Model download cancelled.', 'AbortError')
      const { done, value } = await reader.read()
      if (done) break
      await writeFully(handle, value)
      hash.update(value)
      downloaded += value.byteLength
      onProgress?.(downloaded, total)
    }
  } catch (error) {
    await handle.close().catch(() => undefined)
    await unlink(temporary).catch(() => undefined)
    throw error
  }
  await handle.close()

  const digest = hash.digest('hex')
  if ((expectedBytes && downloaded !== expectedBytes) || (sha256 && digest !== sha256.toLowerCase())) {
    await unlink(temporary).catch(() => undefined)
    throw new Error(`Model verification failed: expected ${sha256 ?? `${expectedBytes} bytes`}, got ${digest} (${downloaded} bytes).`)
  }
  await rename(temporary, target)
  return target
}

async function isValid(path: string, sha256?: string, expectedBytes?: number): Promise<boolean> {
  try {
    const info = await stat(path)
    if (!info.isFile() || (expectedBytes && info.size !== expectedBytes)) return false
    if (!sha256) return true
    const hash = createHash('sha256')
    for await (const chunk of createReadStream(path)) hash.update(chunk)
    return hash.digest('hex') === sha256.toLowerCase()
  } catch {
    return false
  }
}

async function writeFully(handle: FileHandle, bytes: Uint8Array): Promise<void> {
  let offset = 0
  while (offset < bytes.length) {
    const { bytesWritten } = await handle.write(bytes, offset, bytes.length - offset)
    if (!bytesWritten) throw new Error('Could not write the model download.')
    offset += bytesWritten
  }
}
