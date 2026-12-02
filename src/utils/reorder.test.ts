import { describe, expect, it } from 'vitest'
import type { TrackState } from '../types/audio'
import { moveTrack, reorderTracks } from './reorder'

const tracks = (ids: string[]): TrackState[] =>
  ids.map((id) => ({
    id,
    name: `${id}.mp3`,
    buffer: {} as AudioBuffer,
    volume: 1,
    pan: 0,
    muted: false,
    soloed: false,
  }))
const ids = (items: TrackState[]) => items.map((item) => item.id)

describe('track reordering', () => {
  it('moves a track before or after a target', () => {
    const items = tracks(['drums', 'bass', 'vocals'])
    expect(ids(reorderTracks(items, 'drums', 'vocals', true))).toEqual(['bass', 'vocals', 'drums'])
    expect(ids(reorderTracks(items, 'vocals', 'drums', false))).toEqual(['vocals', 'drums', 'bass'])
  })

  it('returns the original list for no-op drags', () => {
    const items = tracks(['drums', 'bass'])
    expect(reorderTracks(items, 'drums', 'drums', true)).toBe(items)
    expect(reorderTracks(items, 'missing', 'bass', true)).toBe(items)
  })

  it('moves one slot by keyboard and reports the new position', () => {
    const items = tracks(['drums', 'bass', 'vocals'])
    const result = moveTrack(items, 'bass', -1)
    expect(ids(result.tracks)).toEqual(['bass', 'drums', 'vocals'])
    expect(result.moved).toEqual({ name: 'bass', position: 1, total: 3 })
    expect(moveTrack(items, 'drums', -1).moved).toBeUndefined()
  })
})
