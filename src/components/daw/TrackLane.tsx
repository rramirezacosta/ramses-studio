import { memo, useEffect, useRef } from 'react'
import {
  AudioLines,
  ClefBass,
  Drum,
  GuitarElectric,
  GripVertical,
  KeyboardMusic,
  MicVocal,
  Music,
  Trash2,
  type LucideIcon,
} from 'lucide-react'
import { useRevealOnScroll } from '../../hooks/useRevealOnScroll'
import { useTranslation } from '../../i18n'
import { useTransportStore } from '../../store/useTransportStore'
import type { TrackState } from '../../types/audio'
import { WaveformDisplay } from './WaveformDisplay'

const colors = ['#7dd3fc', '#c4b5fd', '#f9a8d4', '#86efac', '#fcd34d', '#fb923c']
const trackDragType = 'application/x-ramses-track'

const stemIcons: Record<string, LucideIcon> = {
  drums: Drum,
  bass: ClefBass,
  guitar: GuitarElectric,
  piano: KeyboardMusic,
  other: Music,
  vocals: MicVocal,
}

function stemTitle(name: string): string {
  return name.replace(/\.[^.]+$/, '')
}

function scrollTrackListAtEdge(container: HTMLElement, pointerY: number) {
  const bounds = container.getBoundingClientRect()
  const edgeSize = Math.min(64, bounds.height / 4)
  const maxScroll = 16
  const distanceFromTop = pointerY - bounds.top
  const distanceFromBottom = bounds.bottom - pointerY

  if (distanceFromTop >= 0 && distanceFromTop < edgeSize) {
    container.scrollTop -= Math.ceil(maxScroll * (1 - distanceFromTop / edgeSize))
  } else if (distanceFromBottom >= 0 && distanceFromBottom < edgeSize) {
    container.scrollTop += Math.ceil(maxScroll * (1 - distanceFromBottom / edgeSize))
  }
}

type TrackPatch = Partial<Pick<TrackState, 'volume' | 'pan' | 'muted' | 'soloed'>>

interface Props {
  track: TrackState
  index: number
  onUpdate: (trackId: string, patch: TrackPatch) => void
  onRemove: (track: TrackState) => void
  dragging: boolean
  trackDragActive: boolean
  dropPosition?: 'before' | 'after'
  onDragStart: (trackId: string) => void
  onDragEnd: () => void
  onDragPosition: (trackId: string, after: boolean) => void
  onDragLeave: (trackId: string) => void
  onDrop: (targetId: string, after: boolean) => void
  onMoveTrack: (trackId: string, delta: -1 | 1) => void
  onSeek: (time: number) => void
  loopRange?: [number, number]
  onRangeChange: (range: [number, number]) => void
  onRangeCommit: (range: [number, number]) => void
  onClearRange: () => void
}

export const TrackLane = memo(function TrackLane({
  track,
  index,
  onUpdate,
  onRemove,
  dragging,
  trackDragActive,
  dropPosition,
  onDragStart,
  onDragEnd,
  onDragPosition,
  onDragLeave,
  onDrop,
  onMoveTrack,
  onSeek,
  loopRange,
  onRangeChange,
  onRangeCommit,
  onClearRange,
}: Props) {
  const t = useTranslation()
  const duration = useTransportStore((store) => store.duration)
  const dragPreviewRef = useRef<HTMLElement | null>(null)
  const laneRef = useRef<HTMLElement>(null)
  useRevealOnScroll(laneRef)
  useEffect(() => () => dragPreviewRef.current?.remove(), [])
  const stemName = track.name
    .replace(/\.[^.]+$/, '')
    .trim()
    .toLowerCase()
  const StemIcon = stemIcons[stemName] ?? AudioLines
  const isOther = stemName === 'other'
  return (
    <section
      ref={laneRef}
      className={`track-lane${dragging ? ' dragging' : ''}${dropPosition ? ` drop-${dropPosition}` : ''}`}
      onDragOver={(event) => {
        const types = Array.from(event.dataTransfer.types)
        if (!trackDragActive && !types.includes(trackDragType) && !types.includes('text/plain')) return
        event.preventDefault()
        const tracks = event.currentTarget.closest('.tracks')
        if (tracks instanceof HTMLElement && tracks.scrollHeight > tracks.clientHeight) {
          scrollTrackListAtEdge(tracks, event.clientY)
        }
        event.dataTransfer.dropEffect = 'move'
        const { top, height } = event.currentTarget.getBoundingClientRect()
        onDragPosition(track.id, event.clientY >= top + height / 2)
      }}
      onDragLeave={(event) => {
        if (event.relatedTarget instanceof Node && event.currentTarget.contains(event.relatedTarget)) return
        onDragLeave(track.id)
      }}
      onDrop={(event) => {
        const types = Array.from(event.dataTransfer.types)
        if (!trackDragActive && !types.includes(trackDragType) && !types.includes('text/plain')) return
        event.preventDefault()
        const { top, height } = event.currentTarget.getBoundingClientRect()
        onDrop(track.id, event.clientY >= top + height / 2)
      }}
    >
      <div className="track-controls">
        <div className="track-name">
          <button
            type="button"
            className="track-drag-handle"
            draggable
            onDragStart={(event) => {
              event.dataTransfer.effectAllowed = 'move'
              event.dataTransfer.setData(trackDragType, track.id)
              event.dataTransfer.setData('text/plain', track.id)
              // A lightweight label instead of a cloned lane: cloning would
              // copy canvases without their pixels and leave detached DOM behind.
              const preview = document.createElement('div')
              preview.className = 'track-drag-preview'
              preview.textContent = stemTitle(track.name)
              document.body.appendChild(preview)
              dragPreviewRef.current?.remove()
              dragPreviewRef.current = preview
              event.dataTransfer.setDragImage(preview, 16, 16)
              onDragStart(track.id)
            }}
            onDragEnd={() => {
              dragPreviewRef.current?.remove()
              dragPreviewRef.current = null
              onDragEnd()
            }}
            onKeyDown={(event) => {
              if (event.key !== 'ArrowUp' && event.key !== 'ArrowDown') return
              event.preventDefault()
              onMoveTrack(track.id, event.key === 'ArrowUp' ? -1 : 1)
            }}
            title={t('dragToReorder')}
            aria-label={t('dragToReorder')}
            aria-keyshortcuts="ArrowUp ArrowDown"
          >
            <GripVertical size={16} />
          </button>
          {isOther ? (
            <strong className="track-stem-label" title={stemTitle(track.name)}>
              {t('otherStem')}
            </strong>
          ) : (
            <strong className="track-stem-icon" title={stemTitle(track.name)} aria-label={stemTitle(track.name)}>
              <StemIcon size={18} />
            </strong>
          )}
        </div>
        <div className="toggle-row">
          <button
            className={track.muted ? 'active mute' : ''}
            onClick={() => onUpdate(track.id, { muted: !track.muted })}
          >
            M
          </button>
          <button
            className={track.soloed ? 'active solo' : ''}
            onClick={() => onUpdate(track.id, { soloed: !track.soloed })}
          >
            S
          </button>
          <button
            className="remove-stem-button"
            onClick={() => onRemove(track)}
            title={t('deleteAction', { name: track.name })}
            aria-label={t('deleteAction', { name: track.name })}
          >
            <Trash2 size={12} />
          </button>
        </div>
        <label className="volume-control">
          VOL{' '}
          <input
            type="range"
            min="0"
            max="1"
            step="0.01"
            value={track.volume}
            onChange={(event) => onUpdate(track.id, { volume: Number(event.target.value) })}
          />{' '}
          <span className="volume-tooltip">{Math.round(track.volume * 100)}%</span>
        </label>
        <label className="pan-control">
          PAN{' '}
          <input
            type="range"
            min="-1"
            max="1"
            step="0.01"
            value={track.pan}
            onChange={(event) => {
              const next = Number(event.target.value)
              onUpdate(track.id, { pan: Math.abs(next) < 0.03 ? 0 : next })
            }}
            style={
              {
                '--pan-left': track.pan < 0 ? Math.abs(track.pan) * 0.55 + 0.1 : 0,
                '--pan-right': track.pan > 0 ? track.pan * 0.55 + 0.1 : 0,
              } as React.CSSProperties
            }
          />{' '}
          {track.pan !== 0 && <span className="pan-tooltip">{Math.round(track.pan * 100)}%</span>}
        </label>
      </div>
      <WaveformDisplay
        buffer={track.buffer}
        color={colors[index % colors.length] ?? colors[0] ?? '#7dd3fc'}
        duration={duration}
        onSeek={onSeek}
        loopRange={loopRange}
        onRangeChange={onRangeChange}
        onRangeCommit={onRangeCommit}
        onClearRange={onClearRange}
      />
    </section>
  )
})
