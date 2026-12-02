import { useEffect, type RefObject } from 'react'

/** Reveal an element with the existing `.scroll-reveal` / `.revealed` CSS when it enters its scrolling parent. */
export function useRevealOnScroll(ref: RefObject<Element | null>): void {
  useEffect(() => {
    const element = ref.current
    if (!element) return
    const root = element.closest('.tracks')
    element.classList.add('scroll-reveal')
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) {
          element.classList.add('revealed')
          observer.disconnect()
        }
      },
      { root, threshold: 0.1 },
    )
    observer.observe(element)
    return () => observer.disconnect()
  }, [ref])
}
