import { memo, useEffect, useRef, useState, type PointerEvent } from 'react'
import { ensurePeaks, type PeakEntry } from '../../audio/peakCache'
import { useTranslation } from '../../i18n'
import { useCurrentTime } from '../../store/transportClock'

interface Props {
  buffer: AudioBuffer
  color: string
  duration: number
  onSeek: (time: number) => void
  loopRange?: [number, number]
  onRangeChange: (range: [number, number]) => void
  onRangeCommit: (range: [number, number]) => void
  onClearRange: () => void
}

const DRAG_THRESHOLD_PX = 4
const parsedColorCache = new Map<string, readonly [number, number, number]>()

function parseRgb(color: string): readonly [number, number, number] {
  const cached = parsedColorCache.get(color)
  if (cached) return cached
  const hex = color.trim().match(/^#([0-9a-f]{3}|[0-9a-f]{6})$/i)?.[1]
  if (hex) {
    const rgb: readonly [number, number, number] =
      hex.length === 3
        ? [parseInt(hex[0]! + hex[0]!, 16), parseInt(hex[1]! + hex[1]!, 16), parseInt(hex[2]! + hex[2]!, 16)]
        : [parseInt(hex.slice(0, 2), 16), parseInt(hex.slice(2, 4), 16), parseInt(hex.slice(4, 6), 16)]
    parsedColorCache.set(color, rgb)
    return rgb
  }
  const tempCanvas = document.createElement('canvas')
  tempCanvas.width = 1
  tempCanvas.height = 1
  const tempCtx = tempCanvas.getContext('2d')
  if (!tempCtx) return [255, 255, 255]
  tempCtx.fillStyle = color
  tempCtx.fillRect(0, 0, 1, 1)
  const [r = 255, g = 255, b = 255] = tempCtx.getImageData(0, 0, 1, 1).data
  const rgb: readonly [number, number, number] = [r, g, b]
  parsedColorCache.set(color, rgb)
  return rgb
}

const Playhead = memo(function Playhead({ duration }: { duration: number }) {
  const currentTime = useCurrentTime()
  if (duration <= 0) return null
  const clamped = Math.max(0, Math.min(currentTime, duration))
  return <div className="waveform-playhead" style={{ left: `${(clamped / duration) * 100}%` }} />
})

export const WaveformDisplay = memo(function WaveformDisplay({
  buffer,
  color,
  duration,
  onSeek,
  loopRange,
  onRangeChange,
  onRangeCommit,
  onClearRange,
}: Props) {
  const t = useTranslation()
  const canvas = useRef<HTMLCanvasElement>(null)
  const dragStart = useRef<number>()
  const dragStartX = useRef<number>(0)
  const draggedBeyondThreshold = useRef(false)
  const [draftRange, setDraftRange] = useState<[number, number]>()
  const [width, setWidth] = useState(0)
  const [peaks, setPeaks] = useState<PeakEntry[] | null>(null)
  const [redrawTick, setRedrawTick] = useState(0)
  const displayedLoopRange = draftRange ?? loopRange

  // Redraw the waveform when the tab becomes visible again after a long period
  // of inactivity — Chromium may lose the canvas 2D context while hidden.
  useEffect(() => {
    const handler = () => {
      if (document.visibilityState === 'visible') setRedrawTick((t) => t + 1)
    }
    document.addEventListener('visibilitychange', handler)
    return () => document.removeEventListener('visibilitychange', handler)
  }, [])

  useEffect(() => {
    const element = canvas.current
    if (!element) return
    const updateWidth = () => {
      const next = Math.max(1, Math.ceil(element.getBoundingClientRect().width))
      setWidth(next)
    }
    updateWidth()
    const observer = new ResizeObserver(updateWidth)
    observer.observe(element)
    return () => observer.disconnect()
  }, [])

  useEffect(() => {
    if (width <= 0) return
    let cancelled = false
    void ensurePeaks(buffer, width).then((result) => {
      if (!cancelled) setPeaks(result)
    })
    return () => {
      cancelled = true
    }
  }, [buffer, width])

  useEffect(() => {
    const element = canvas.current
    if (!element || width <= 0) return
    const height = element.getBoundingClientRect().height
    const ratio = window.devicePixelRatio || 1
    // putImageData writes in device pixels and ignores the canvas transform,
    // so the ImageData must cover the full backing store, not the CSS box.
    // Otherwise on HiDPI screens only the top-left 1/ratio of the canvas is
    // painted and the waveform appears cropped to a fraction of its width.
    const pixelWidth = Math.max(1, Math.round(width * ratio))
    const pixelHeight = Math.max(1, Math.round(height * ratio))
    element.width = pixelWidth
    element.height = pixelHeight
    const context = element.getContext('2d')
    if (!context) return
    if (!peaks) {
      context.clearRect(0, 0, pixelWidth, pixelHeight)
      return
    }
    const center = pixelHeight / 2

    // Compute loop range in peak-column coordinates for dimming
    let loopLeft = -1,
      loopRight = -1
    if (displayedLoopRange && duration > 0) {
      loopLeft = (displayedLoopRange[0] / duration) * peaks.length
      loopRight = (displayedLoopRange[1] / duration) * peaks.length
    }
    const hasLoop = loopLeft >= 0 && loopRight >= 0

    const [r, g, b] = parseRgb(color)

    // Build ImageData buffer for the entire waveform in a single pass
    const imageData = context.createImageData(pixelWidth, pixelHeight)
    const data = imageData.data

    // Fill background: transparent (already zeroed by createImageData)
    // Draw faint horizontal center line (~1 CSS pixel thick)
    const centerLineThickness = Math.max(1, Math.round(ratio))
    const centerY = Math.floor(center - centerLineThickness / 2)
    for (let x = 0; x < pixelWidth; x += 1) {
      for (let y = centerY; y < centerY + centerLineThickness; y += 1) {
        const idx = (y * pixelWidth + x) * 4
        data[idx] = 255
        data[idx + 1] = 255
        data[idx + 2] = 255
        data[idx + 3] = 15 // ~6% opacity
      }
    }

    // Draw waveform bars into the ImageData buffer. Peaks are computed per
    // CSS pixel column; spread each column across its device-pixel slice.
    const peakLen = peaks.length
    for (let index = 0; index < peakLen; index += 1) {
      const peak = peaks[index]
      if (!peak) continue
      const { min, max } = peak
      const yTop = Math.max(0, Math.floor(center + min * center))
      const yBottom = Math.min(pixelHeight - 1, Math.floor(center + max * center))

      const isDimmed = hasLoop && (index < loopLeft || index > loopRight)
      const alpha = isDimmed ? 77 : 255 // 0.3 * 255 ≈ 77 for dimmed

      const xStart = Math.floor((index / peakLen) * pixelWidth)
      const xEnd = Math.max(xStart + 1, Math.floor(((index + 1) / peakLen) * pixelWidth))
      for (let x = xStart; x < xEnd; x += 1) {
        for (let y = yTop; y <= yBottom; y += 1) {
          const idx = (y * pixelWidth + x) * 4
          data[idx] = r
          data[idx + 1] = g
          data[idx + 2] = b
          data[idx + 3] = alpha
        }
      }
    }

    // Single canvas call to render the entire waveform
    context.putImageData(imageData, 0, 0)
  }, [buffer, color, width, peaks, displayedLoopRange, duration, redrawTick])

  const timeAt = (event: PointerEvent<HTMLDivElement>) => {
    const bounds = event.currentTarget.getBoundingClientRect()
    if (bounds.width <= 0 || duration <= 0) return 0
    return Math.max(0, Math.min(((event.clientX - bounds.left) / bounds.width) * duration, duration))
  }

  const loopStyle =
    displayedLoopRange && duration > 0
      ? {
          left: `${(displayedLoopRange[0] / duration) * 100}%`,
          width: `${((displayedLoopRange[1] - displayedLoopRange[0]) / duration) * 100}%`,
        }
      : undefined

  const finishRangeSelection = (event: PointerEvent<HTMLDivElement>) => {
    if (dragStart.current === undefined) return
    const end = timeAt(event)
    const range: [number, number] = [Math.min(dragStart.current, end), Math.max(dragStart.current, end)]
    const wasDrag = draggedBeyondThreshold.current
    dragStart.current = undefined
    draggedBeyondThreshold.current = false
    setDraftRange(undefined)

    const seekOutsideRange = () => {
      if (loopRange && (end < loopRange[0] || end > loopRange[1])) onClearRange()
      onSeek(end)
    }
    if (!wasDrag || range[1] - range[0] < 2) {
      // Click or drag shorter than the minimum 2s loop: treat as a seek without
      // clearing an active loop unless the user clicked outside it.
      seekOutsideRange()
    } else {
      onRangeChange(range)
      onRangeCommit(range)
    }
  }

  return (
    <div
      className="waveform-container"
      title={t('dragToLoopRange')}
      onContextMenu={(event) => {
        event.preventDefault()
        onClearRange()
      }}
      onPointerDown={(event) => {
        if (event.button !== 0) return
        dragStart.current = timeAt(event)
        dragStartX.current = event.clientX
        draggedBeyondThreshold.current = false
        event.currentTarget.setPointerCapture(event.pointerId)
      }}
      onPointerMove={(event) => {
        if (dragStart.current === undefined) return
        if (!draggedBeyondThreshold.current && Math.abs(event.clientX - dragStartX.current) < DRAG_THRESHOLD_PX) return
        draggedBeyondThreshold.current = true
        const end = timeAt(event)
        setDraftRange([Math.min(dragStart.current, end), Math.max(dragStart.current, end)])
      }}
      onPointerUp={finishRangeSelection}
      onPointerCancel={finishRangeSelection}
    >
      <canvas ref={canvas} className="waveform" />
      {loopStyle && <div className="loop-selection" style={loopStyle} />}
      <Playhead duration={duration} />
    </div>
  )
})
