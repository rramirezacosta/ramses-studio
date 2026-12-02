import { useEffect } from 'react'
import type { AudioEngine } from '../audio/AudioEngine'

interface Params {
  dialogOpen: boolean
  libraryManageView: boolean
  draggingTrack: boolean
  importing: boolean
  engine: AudioEngine
  togglePlayback: () => void
  seek: (time: number) => void
  exportMix: () => void
  openImportSource: () => void
  closeLibraryManager: () => void
  endTrackDrag: () => void
}

/** Global playback/import shortcuts. Escape for native modals is handled by the dialogs themselves. */
export function useGlobalShortcuts({
  dialogOpen,
  libraryManageView,
  draggingTrack,
  importing,
  engine,
  togglePlayback,
  seek,
  exportMix,
  openImportSource,
  closeLibraryManager,
  endTrackDrag,
}: Params) {
  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      const onControl =
        event.target instanceof HTMLElement &&
        Boolean(event.target.closest('input, textarea, select, button, a, [contenteditable="true"]'))

      if (event.key === 'Escape' && !dialogOpen) {
        if (libraryManageView) closeLibraryManager()
        else if (draggingTrack) endTrackDrag()
        return
      }
      if (dialogOpen || onControl) return

      if (event.code === 'Space') {
        event.preventDefault()
        togglePlayback()
      } else if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
        event.preventDefault()
        const delta = (event.key === 'ArrowLeft' ? -1 : 1) * (event.shiftKey ? 0.5 : 5)
        seek(Math.min(Math.max(engine.position + delta, 0), engine.duration))
      } else if (
        (event.ctrlKey || event.metaKey) &&
        !event.altKey &&
        !event.shiftKey &&
        event.key.toLowerCase() === 'e'
      ) {
        event.preventDefault()
        void exportMix()
      } else if (
        (event.ctrlKey || event.metaKey) &&
        !event.altKey &&
        !event.shiftKey &&
        event.key.toLowerCase() === 'o'
      ) {
        event.preventDefault()
        if (!importing) openImportSource()
      }
    }
    window.addEventListener('keydown', handleKeyDown)
    return () => window.removeEventListener('keydown', handleKeyDown)
  }, [
    dialogOpen,
    libraryManageView,
    draggingTrack,
    importing,
    engine,
    togglePlayback,
    seek,
    exportMix,
    openImportSource,
    closeLibraryManager,
    endTrackDrag,
  ])
}
