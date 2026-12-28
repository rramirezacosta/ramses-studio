import { getKv, setKv } from '../db/db'
import type { TrackState } from '../types/audio'

/**
 * Per-song practice state: how the user had the mixer set (volumes, mutes,
 * solos) and the loop they was working on. Persisted in the `kv` store and
 * restored when the song opens, so a session of practicing survives restarts.
 */

export interface PracticeState {
  /** Stem-level mixer settings keyed by stem name. */
  tracks: Record<string, Pick<TrackState, 'volume' | 'pan' | 'muted' | 'soloed'>>
  loopRange?: [number, number]
  looping?: boolean
}

const KEY = 'practice-state'

let practiceQueue: Promise<unknown> = Promise.resolve()

function enqueue<T>(task: () => Promise<T>): Promise<T> {
  const next = practiceQueue.then(task, task)
  practiceQueue = next.then(
    () => undefined,
    () => undefined,
  )
  return next
}

const loadAll = async (): Promise<Record<string, PracticeState>> =>
  (await getKv<Record<string, PracticeState>>(KEY)) ?? {}

export const loadPracticeState = async (name: string): Promise<PracticeState | undefined> => (await loadAll())[name]

export function savePracticeState(name: string, state: PracticeState): Promise<void> {
  return enqueue(async () => {
    const all = await loadAll()
    all[name] = state
    await setKv(KEY, all)
  })
}

export function deletePracticeState(name: string): Promise<void> {
  return enqueue(async () => {
    const all = await loadAll()
    if (!Object.prototype.hasOwnProperty.call(all, name)) return
    delete all[name]
    await setKv(KEY, all)
  })
}

export function renamePracticeState(oldName: string, newName: string): Promise<void> {
  return enqueue(async () => {
    const all = await loadAll()
    const previous = all[oldName]
    if (!previous) return
    all[newName] = previous
    delete all[oldName]
    await setKv(KEY, all)
  })
}
