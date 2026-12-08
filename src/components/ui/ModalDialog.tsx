import { useEffect, useRef, type ReactNode } from 'react'
import { createPortal } from 'react-dom'

interface ModalDialogProps {
  children: ReactNode
  onClose: () => void
  /** False while an operation must not be dismissed (model download in progress). */
  dismissable?: boolean
  disableTabNavigation?: boolean
  label?: string
  labelledBy?: string
  describedBy?: string
}

/**
 * Native modal: `showModal()` gives us focus trapping, focus restore and Escape
 * handling for free while the `.dialog-backdrop` CSS keeps the existing look.
 */
export function ModalDialog({
  children,
  onClose,
  dismissable = true,
  disableTabNavigation = false,
  label,
  labelledBy,
  describedBy,
}: ModalDialogProps) {
  const ref = useRef<HTMLDialogElement>(null)

  useEffect(() => {
    const element = ref.current
    if (!element) return
    if (!element.open) element.showModal()
    return () => {
      if (element.open) element.close()
    }
  }, [])

  return createPortal(
    <dialog
      ref={ref}
      className="dialog-backdrop app-dialog"
      onKeyDown={(event) => {
        if (disableTabNavigation && event.key === 'Tab') event.preventDefault()
      }}
      onCancel={(event) => {
        event.preventDefault()
        if (dismissable) onClose()
      }}
      onClick={(event) => {
        if (event.target === event.currentTarget && dismissable) onClose()
      }}
      aria-label={label}
      aria-labelledby={labelledBy}
      aria-describedby={describedBy}
    >
      {children}
    </dialog>,
    document.body,
  )
}
