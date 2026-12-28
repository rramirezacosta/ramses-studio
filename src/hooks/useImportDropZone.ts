import { useEffect, useRef, useState } from 'react'
import { validateYouTubeUrl } from '../utils/youtubeUrl'

/** Window-wide file drop and YouTube URL paste, with handlers kept fresh without re-subscribing. */
export function useImportDropZone(
  onDropFile: (file: File) => void,
  onPasteUrl: (url: string) => void,
  importing: boolean,
) {
  const [dragOver, setDragOver] = useState(false)
  const handlers = useRef({ onDropFile, onPasteUrl, importing })
  useEffect(() => {
    handlers.current = { onDropFile, onPasteUrl, importing }
  }, [onDropFile, onPasteUrl, importing])

  useEffect(() => {
    let dragCounter = 0
    const isFileDrag = (event: DragEvent) => Boolean(event.dataTransfer?.types?.includes('Files'))
    const onDragEnter = (event: DragEvent) => {
      if (isFileDrag(event)) {
        dragCounter += 1
        setDragOver(true)
      }
    }
    const onDragLeave = (event: DragEvent) => {
      if (isFileDrag(event)) {
        dragCounter = Math.max(0, dragCounter - 1)
        if (dragCounter === 0) setDragOver(false)
      }
    }
    const onDragOver = (event: DragEvent) => {
      if (isFileDrag(event)) {
        event.preventDefault()
        if (event.dataTransfer) event.dataTransfer.dropEffect = 'copy'
      }
    }
    const onDrop = (event: DragEvent) => {
      if (!event.dataTransfer?.files?.length) return
      event.preventDefault()
      dragCounter = 0
      setDragOver(false)
      if (handlers.current.importing) return
      const file = event.dataTransfer.files[0]
      if (file) handlers.current.onDropFile(file)
    }
    window.addEventListener('dragenter', onDragEnter)
    window.addEventListener('dragleave', onDragLeave)
    window.addEventListener('dragover', onDragOver)
    window.addEventListener('drop', onDrop)
    return () => {
      window.removeEventListener('dragenter', onDragEnter)
      window.removeEventListener('dragleave', onDragLeave)
      window.removeEventListener('dragover', onDragOver)
      window.removeEventListener('drop', onDrop)
    }
  }, [])

  useEffect(() => {
    const onPaste = (event: ClipboardEvent) => {
      if (handlers.current.importing) return
      // When the URL input itself is focused, let the browser paste normally.
      const target = event.target as HTMLElement | null
      if (target?.closest('input, textarea, [contenteditable="true"]')) return
      const text = event.clipboardData?.getData('text')?.trim()
      if (text && validateYouTubeUrl(text) === undefined) handlers.current.onPasteUrl(text)
    }
    window.addEventListener('paste', onPaste)
    return () => window.removeEventListener('paste', onPaste)
  }, [])

  return dragOver
}
