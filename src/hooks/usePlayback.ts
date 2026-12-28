import { useCallback, useEffect, useRef, useState } from 'react'
import type { AudioEngine } from '../audio/AudioEngine'
import type { Translate } from '../i18n'
import { loadPracticeState, savePracticeState } from '../store/practice'
import { getSongByName } from '../store/useLibraryStore'
import { useSyncStore } from '../store/useSyncStore'
import { setClockTime } from '../store/transportClock'
import { useTransportStore } from '../store/useTransportStore'
import type { Song, TrackState } from '../types/audio'
import type { ConfirmData } from '../types/dialogs'
import { errorMessage } from '../utils/errorMessage'
import { songDisplayName } from '../utils/songName'

type TransportPatch = Partial<
  Pick<ReturnType<typeof useTransportStore.getState>, 'duration' | 'isPlaying' | 'masterVolume'>
>
type LibraryActions = {
  getStemBuffer: (name: string, stemName: string) => Promise<ArrayBuffer>
  touchSong: (name: string, patch: { duration?: number }) => Promise<void>
  deleteStem: (name: string, stemName: string) => Promise<void>
}

interface Params {
  engine: AudioEngine
  library: LibraryActions
  setTransport: (patch: TransportPatch) => void
  setError: (message?: string) => void
  setNotice: (message?: string) => void
  confirm: (data: ConfirmData) => void
  t: Translate
}

/** Song loading, transport controls, looping, mixer updates and per-song practice state. */
export function usePlayback({ engine, library, setTransport, setError, setNotice, confirm, t }: Params) {
  const [activeSong, setActiveSong] = useState<string>()
  const [tracks, setTracks] = useState<TrackState[]>([])
  const [loadingSong, setLoadingSong] = useState<string>()
  const [downloading, setDownloading] = useState<{ name: string; percent: number }>()
  const [loopRange, setLoopRange] = useState<[number, number]>()
  const [looping, setLooping] = useState(false)
  const loadSeqRef = useRef(0)

  const unloadEngine = useCallback(() => {
    if (typeof engine.unload === 'function') engine.unload()
    else engine.stop()
  }, [engine])

  const selectSong = useCallback(
    async (song: Song) => {
      const seq = ++loadSeqRef.current
      setNotice(undefined)
      unloadEngine()
      setActiveSong(undefined)
      setLoadingSong(song.name)
      setTracks([])
      setLoopRange(undefined)
      setLooping(false)
      setClockTime(0)
      setTransport({ duration: 0, isPlaying: false })
      setError(undefined)
      try {
        let target = song
        if (song.remoteOnly) {
          // On-demand download: the song only exists on Drive until now.
          if (!useSyncStore.getState().connected) throw new Error(t('driveSongOffline'))
          setDownloading({ name: song.name, percent: 0 })
          await useSyncStore.getState().downloadSong(song.name, (percent) => {
            if (seq === loadSeqRef.current) setDownloading({ name: song.name, percent })
          })
          if (seq !== loadSeqRef.current) return
          target = getSongByName(song.name) ?? song
        }
        let loaded = await Promise.all(
          target.stems.map(async (stemName) => {
            const readStem = () => library.getStemBuffer(target.name, stemName)
            return {
              id: stemName,
              name: stemName,
              // Transfer bytes straight to the decode worker; only on failure do we
              // read the blob from IndexedDB a second time for the fallback.
              buffer: await engine.decode(await readStem(), readStem),
              volume: 0.85,
              pan: 0,
              muted: false,
              soloed: false,
            }
          }),
        )
        if (seq !== loadSeqRef.current) return
        const savedPractice = await loadPracticeState(target.name)
        if (seq !== loadSeqRef.current) return
        if (savedPractice) {
          loaded = loaded.map((track) => ({ ...track, ...(savedPractice.tracks[track.name] ?? {}) }))
        }
        engine.load(loaded)
        // Keep the master GainNode, slider and export render in agreement.
        engine.setMasterVolume(useTransportStore.getState().masterVolume)
        engine.setLoopRange()
        setTracks(loaded)
        setActiveSong(target.name)
        const restoredLoop =
          savedPractice?.loopRange && savedPractice.loopRange[1] - savedPractice.loopRange[0] >= 2
            ? ([
                Math.max(0, Math.min(savedPractice.loopRange[0], engine.duration)),
                Math.max(0, Math.min(savedPractice.loopRange[1], engine.duration)),
              ] as [number, number])
            : undefined
        const validLoop = restoredLoop && restoredLoop[1] - restoredLoop[0] >= 2 ? restoredLoop : undefined
        const restoredLooping = Boolean(validLoop && savedPractice?.looping)
        setLoopRange(validLoop)
        setLooping(restoredLooping)
        if (validLoop && restoredLooping) engine.setLoopRange({ start: validLoop[0], end: validLoop[1] })
        setClockTime(0)
        setTransport({ duration: engine.duration, isPlaying: false })
        await library.touchSong(target.name, { duration: engine.duration })
      } catch (reason) {
        if (seq !== loadSeqRef.current) return
        setError(t('loadSongFailed', { name: song.name, message: errorMessage(reason, t('unknownAudioLoadingError')) }))
      } finally {
        if (seq === loadSeqRef.current) {
          setLoadingSong(undefined)
          setDownloading(undefined)
        }
      }
    },
    [engine, library, setTransport, setError, setNotice, t, unloadEngine],
  )

  const seek = useCallback(
    (time: number) => {
      engine.seek(time)
      setClockTime(engine.position)
    },
    [engine],
  )

  const updateLoopRange = useCallback((range: [number, number]) => {
    setLoopRange(range[1] - range[0] >= 2 ? range : undefined)
  }, [])

  const startLoopRange = useCallback(
    (range: [number, number]) => {
      if (range[1] - range[0] < 2) return
      engine.setLoopRange({ start: range[0], end: range[1] })
      engine.seek(range[0])
      if (!engine.isPlaying) engine.play()
      setLoopRange(range)
      setLooping(true)
      setClockTime(range[0])
      setTransport({ isPlaying: true })
    },
    [engine, setTransport],
  )

  const toggleLoop = useCallback(() => {
    if (!loopRange) return
    const nextLooping = !looping
    setLooping(nextLooping)
    engine.setLoopRange(nextLooping ? { start: loopRange[0], end: loopRange[1] } : undefined)
  }, [loopRange, looping, engine])

  const clearLoopRange = useCallback(() => {
    engine.setLoopRange()
    setLoopRange(undefined)
    setLooping(false)
  }, [engine])

  const togglePlayback = useCallback(() => {
    if (engine.isPlaying) engine.pause()
    else engine.play()
    setTransport({ isPlaying: engine.isPlaying })
  }, [engine, setTransport])

  const stopPlayback = useCallback(() => {
    engine.stop()
    setClockTime(0)
    setTransport({ isPlaying: false })
  }, [engine, setTransport])

  const setMasterVolume = useCallback(
    (masterVolume: number) => {
      engine.setMasterVolume(masterVolume)
      setTransport({ masterVolume })
    },
    [engine, setTransport],
  )

  const updateTrack = useCallback(
    (trackId: string, patch: Partial<Pick<TrackState, 'volume' | 'pan' | 'muted' | 'soloed'>>) => {
      engine.updateTrack(trackId, patch)
      setTracks((items) => items.map((item) => (item.id === trackId ? { ...item, ...patch } : item)))
    },
    [engine],
  )

  const clearActive = useCallback(() => {
    loadSeqRef.current += 1
    unloadEngine()
    engine.setLoopRange()
    setActiveSong(undefined)
    setLoadingSong(undefined)
    setDownloading(undefined)
    setTracks([])
    setLoopRange(undefined)
    setLooping(false)
    setClockTime(0)
    setTransport({ duration: 0, isPlaying: false })
  }, [engine, setTransport, unloadEngine])

  const deleteStem = useCallback(
    (track: TrackState) => {
      if (!track || !activeSong) return
      const stemTitle = track.name.replace(/\.[^.]+$/, '')
      const targetSong = activeSong
      confirm({
        title: t('deleteStemTitle'),
        body: t('deleteStemBody', { stem: stemTitle, song: songDisplayName(targetSong) }),
        action: async () => {
          try {
            await library.deleteStem(targetSong, track.name)
            engine.removeTrack(track.id)
            useSyncStore.getState().scheduleSync()
            if (engine.duration <= 0) {
              clearActive()
            } else {
              setTracks((items) => items.filter((item) => item.id !== track.id))
              setTransport({ duration: engine.duration })
            }
          } catch (reason) {
            setError(
              t('deleteStemFailed', { stem: track.name, message: errorMessage(reason, t('unknownStemDeletionError')) }),
            )
          }
        },
      })
    },
    [activeSong, clearActive, confirm, engine, library, setError, setTransport, t],
  )

  // Persist mixer/loop state per song so practicing survives restarts.
  useEffect(() => {
    if (!activeSong || !tracks.length) return
    const timer = window.setTimeout(() => {
      void savePracticeState(activeSong, {
        tracks: Object.fromEntries(
          tracks.map((track) => [
            track.name,
            { volume: track.volume, pan: track.pan, muted: track.muted, soloed: track.soloed },
          ]),
        ),
        ...(loopRange ? { loopRange } : {}),
        looping,
      })
    }, 400)
    return () => window.clearTimeout(timer)
  }, [activeSong, tracks, loopRange, looping])

  return {
    activeSong,
    setActiveSong,
    tracks,
    setTracks,
    loadingSong,
    downloading,
    setDownloading,
    loopRange,
    looping,
    selectSong,
    seek,
    updateLoopRange,
    startLoopRange,
    toggleLoop,
    clearLoopRange,
    togglePlayback,
    stopPlayback,
    setMasterVolume,
    updateTrack,
    deleteStem,
    clearActive,
  }
}
