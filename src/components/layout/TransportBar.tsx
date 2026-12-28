import { memo } from 'react'
import { Download, Pause, Play, Repeat, RotateCcw, Square } from 'lucide-react'
import { useTranslation } from '../../i18n'
import { useCurrentTime } from '../../store/transportClock'
import { useTransportStore } from '../../store/useTransportStore'

interface Props {
  loopRange?: [number, number]
  looping: boolean
  exportingMix: boolean
  exportingStems: boolean
  exportPopupOpen: boolean
  onPlayPause: () => void
  onStop: () => void
  onSeek: (value: number) => void
  onMasterVolume: (value: number) => void
  onToggleLoop: () => void
  onToggleExportPopup: () => void
}

const formatTime = (seconds: number) => {
  const safe = Number.isFinite(seconds) ? Math.max(0, seconds) : 0
  const minutes = Math.floor(safe / 60)
  return `${minutes}:${Math.floor(safe % 60)
    .toString()
    .padStart(2, '0')}`
}

export const TransportBar = memo(function TransportBar(props: Props) {
  const t = useTranslation()
  const isPlaying = useTransportStore((store) => store.isPlaying)
  const currentTime = useCurrentTime()
  const duration = useTransportStore((store) => store.duration)
  const masterVolume = useTransportStore((store) => store.masterVolume)

  const exporting = props.exportingMix || props.exportingStems

  const hasSong = duration > 0

  return (
    <header className={`transport${isPlaying ? ' playing' : ''}`}>
      <div className="transport-controls">
        <button
          className="icon-button"
          onClick={props.onStop}
          disabled={!hasSong}
          title={t('stop')}
          aria-label={t('stop')}
        >
          <Square size={16} />
        </button>
        <button
          className="play-button"
          onClick={props.onPlayPause}
          disabled={!hasSong}
          title={t('playPause')}
          aria-label={t('playPause')}
        >
          {isPlaying ? <Pause size={19} fill="currentColor" /> : <Play size={19} fill="currentColor" />}
        </button>
        <button
          className="icon-button"
          onClick={() => props.onSeek(0)}
          disabled={!hasSong}
          title={t('returnToStart')}
          aria-label={t('returnToStart')}
        >
          <RotateCcw size={16} />
        </button>
        <button
          className={`icon-button loop-button ${props.looping ? 'active' : ''}`}
          onClick={props.onToggleLoop}
          disabled={!props.loopRange}
          aria-pressed={props.looping}
          title={props.loopRange ? t('loopSelectedRange') : t('dragToLoop')}
          aria-label={t('loopSelectedRange')}
        >
          <Repeat size={16} />
        </button>
      </div>
      <div className="time-readout">
        {formatTime(currentTime)} <span>/ {formatTime(duration)}</span>
      </div>
      {props.loopRange && (
        <div className="loop-readout">
          {t('loopReadout')} {formatTime(props.loopRange[0])}–{formatTime(props.loopRange[1])}
        </div>
      )}
      <input
        className="seek"
        type="range"
        min="0"
        max={Math.max(duration, 0.01)}
        step="0.01"
        value={currentTime}
        disabled={!hasSong}
        aria-label={t('playPause')}
        aria-valuetext={`${formatTime(currentTime)} / ${formatTime(duration)}`}
        onChange={(event) => props.onSeek(Number(event.target.value))}
      />
      <label className="master-volume">
        {t('master')}{' '}
        <input
          type="range"
          min="0"
          max="1"
          step="0.01"
          value={masterVolume}
          disabled={!hasSong}
          onChange={(event) => props.onMasterVolume(Number(event.target.value))}
        />
      </label>
      <button
        className="export-mix-button"
        onClick={() => {
          if (duration && !exporting) props.onToggleExportPopup()
        }}
        disabled={!duration || exporting}
        aria-expanded={props.exportPopupOpen}
        aria-haspopup="dialog"
        aria-label={t('exportMixAria')}
      >
        <Download size={14} /> {exporting ? t('exporting') : t('export')}
      </button>
    </header>
  )
})
