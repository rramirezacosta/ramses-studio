import type { TrackState } from '../types/audio'

/** Move a track before or after another track. Returns the original array when nothing changes. */
export function reorderTracks(items: TrackState[], sourceId: string, targetId: string, after: boolean): TrackState[] {
  if (sourceId === targetId) return items
  const sourceIndex = items.findIndex((item) => item.id === sourceId)
  const targetIndex = items.findIndex((item) => item.id === targetId)
  if (sourceIndex < 0 || targetIndex < 0) return items
  const source = items[sourceIndex]
  if (!source) return items
  const reordered = [...items]
  reordered.splice(sourceIndex, 1)
  const insertionIndex = targetIndex + Number(after) - Number(sourceIndex < targetIndex)
  if (insertionIndex === sourceIndex) return items
  reordered.splice(insertionIndex, 0, source)
  return reordered
}

/** Move a track one slot up/down; carries the data needed for the screen-reader announcement. */
export function moveTrack(
  items: TrackState[],
  trackId: string,
  delta: -1 | 1,
): { tracks: TrackState[]; moved?: { name: string; position: number; total: number } } {
  const sourceIndex = items.findIndex((item) => item.id === trackId)
  const targetIndex = sourceIndex + delta
  if (sourceIndex < 0 || targetIndex < 0 || targetIndex >= items.length) return { tracks: items }
  const source = items[sourceIndex]
  if (!source) return { tracks: items }
  const reordered = [...items]
  reordered.splice(sourceIndex, 1)
  reordered.splice(targetIndex, 0, source)
  return {
    tracks: reordered,
    moved: {
      name: source.name.replace(/\.[^.]+$/, ''),
      position: targetIndex + 1,
      total: items.length,
    },
  }
}
