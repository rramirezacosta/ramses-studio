import { getKv, setKv } from '../db/db'

/**
 * Deletion tombstones for two-way Drive sync, recorded immediately on every
 * local delete/rename so deletions made while offline still propagate.
 * Pending (unsynced) tombstones live in the `kv` store and get merged into
 * the remote manifest at sync time.
 */

const PENDING_KEY = 'drive-sync-tombstones'

export type PendingTombstones = Record<string, number>

let pendingQueue: Promise<unknown> = Promise.resolve()

function enqueue<T>(task: () => Promise<T>): Promise<T> {
  const next = pendingQueue.then(task, task)
  pendingQueue = next.then(
    () => undefined,
    () => undefined,
  )
  return next
}

export const getPendingTombstones = async (): Promise<PendingTombstones> => {
  const stored = (await getKv<PendingTombstones>(PENDING_KEY)) ?? {}
  return Object.assign(Object.create(null) as PendingTombstones, stored)
}

export function recordTombstone(slug: string): Promise<void> {
  return enqueue(async () => {
    const pending = await getPendingTombstones()
    pending[slug] = Date.now()
    await setKv(PENDING_KEY, { ...pending })
  })
}

/** Remove a pending tombstone (e.g. the slug was re-imported after a delete). Returns true when one was cleared. */
export function clearTombstone(slug: string): Promise<boolean> {
  return enqueue(async () => {
    const pending = await getPendingTombstones()
    if (!Object.prototype.hasOwnProperty.call(pending, slug)) return false
    delete pending[slug]
    await setKv(PENDING_KEY, { ...pending })
    return true
  })
}

/**
 * Clear only tombstones that were already captured in `committed` (matching or
 * older timestamp), preserving deletions recorded while a sync was in flight.
 */
export function clearTombstonesUpTo(committed: PendingTombstones): Promise<void> {
  return enqueue(async () => {
    const pending = await getPendingTombstones()
    let changed = false
    for (const [slug, committedAt] of Object.entries(committed)) {
      const currentAt = pending[slug]
      if (currentAt !== undefined && currentAt <= committedAt) {
        delete pending[slug]
        changed = true
      }
    }
    if (changed) await setKv(PENDING_KEY, { ...pending })
  })
}

export function clearAllTombstones(): Promise<void> {
  return enqueue(async () => {
    await setKv(PENDING_KEY, {})
  })
}
