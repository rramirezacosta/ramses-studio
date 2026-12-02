type StorageEstimate = { usage: number; quota: number }

/** Browser quota is unavailable for some origins; fall back to the native estimate. */
export async function estimateStorage(): Promise<StorageEstimate | undefined> {
  try {
    const browser = await navigator.storage?.estimate?.()
    if (browser?.quota) return { usage: browser.usage ?? 0, quota: browser.quota }
  } catch {
    // Try the native estimate below.
  }
  try {
    const native = await window.api?.getStorageEstimate?.()
    if (native?.quota) return native
  } catch {
    // Keep the previous value; the settings UI tolerates undefined.
  }
  return undefined
}
