import { useEffect, type RefObject } from 'react'

const SCROLL_IDLE_MS = 2000

/** Fade a scrollable element's scrollbar after a period of inactivity. */
export function useScrollIdle(ref: RefObject<HTMLElement | null>): void {
  useEffect(() => {
    const element = ref.current
    if (!element) return
    let timer: ReturnType<typeof setTimeout>
    const onScroll = () => {
      element.classList.remove('idle')
      clearTimeout(timer)
      timer = setTimeout(() => element.classList.add('idle'), SCROLL_IDLE_MS)
    }
    element.addEventListener('scroll', onScroll, { passive: true })
    onScroll()
    return () => {
      clearTimeout(timer)
      element.removeEventListener('scroll', onScroll)
    }
  }, [ref])
}
