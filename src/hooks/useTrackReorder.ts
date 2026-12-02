import { useCallback, useState } from 'react'
import type { Translate } from '../i18n'
import type { TrackState } from '../types/audio'
import { moveTrack, reorderTracks } from '../utils/reorder'

interface Params {
  tracks: TrackState[]
  setTracks: (update: TrackState[] | ((items: TrackState[]) => TrackState[])) => void
  t: Translate
}

/** Drag-and-drop and keyboard reordering of track lanes. */
export function useTrackReorder({ tracks, setTracks, t }: Params) {
  const [draggedTrackId, setDraggedTrackId] = useState<string>()
  const [trackDropTarget, setTrackDropTarget] = useState<{ trackId: string; after: boolean }>()
  const [trackMoveAnnouncement, setTrackMoveAnnouncement] = useState('')

  const startTrackDrag = useCallback((trackId: string) => {
    setTrackDropTarget(undefined)
    setDraggedTrackId(trackId)
  }, [])

  const endTrackDrag = useCallback(() => {
    setDraggedTrackId(undefined)
    setTrackDropTarget(undefined)
  }, [])

  const updateTrackDropTarget = useCallback(
    (trackId: string, after: boolean) => {
      if (!draggedTrackId || draggedTrackId === trackId) {
        setTrackDropTarget(undefined)
        return
      }
      setTrackDropTarget((current) =>
        current?.trackId === trackId && current.after === after ? current : { trackId, after },
      )
    },
    [draggedTrackId],
  )

  const clearTrackDropTarget = useCallback((trackId: string) => {
    setTrackDropTarget((current) => (current?.trackId === trackId ? undefined : current))
  }, [])

  const dropTrack = useCallback(
    (targetId: string, after: boolean) => {
      if (!draggedTrackId) return
      endTrackDrag()
      setTracks((items) => reorderTracks(items, draggedTrackId, targetId, after))
    },
    [draggedTrackId, endTrackDrag, setTracks],
  )

  const moveTrackByKeyboard = useCallback(
    (trackId: string, delta: -1 | 1) => {
      const result = moveTrack(tracks, trackId, delta)
      if (!result.moved) return
      setTracks(result.tracks)
      setTrackMoveAnnouncement(t('trackMoved', result.moved))
    },
    [tracks, setTracks, t],
  )

  return {
    draggedTrackId,
    trackDropTarget,
    trackMoveAnnouncement,
    startTrackDrag,
    endTrackDrag,
    updateTrackDropTarget,
    clearTrackDropTarget,
    dropTrack,
    moveTrackByKeyboard,
  }
}
