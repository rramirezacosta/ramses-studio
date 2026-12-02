import { useSyncExternalStore } from 'react'

/**
 * Playback position lives outside React state: it changes every frame, while
 * only the playhead and the time readout need to re-render at that rate.
 */
let currentTime = 0
const listeners = new Set<() => void>()

export function setClockTime(time: number): void {
  if (time === currentTime || !Number.isFinite(time)) return
  currentTime = time
  listeners.forEach((listener) => listener())
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

function getSnapshot(): number {
  return currentTime
}

export function useCurrentTime(): number {
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot)
}
