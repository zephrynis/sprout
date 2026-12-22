import { useEffect, useLayoutEffect, type RefObject } from 'react'

/** Sizes a textarea to its text. The stylesheet's min-height (a taller field while editing) is lifted while
 *  measuring, so the height kept after editing is the text's own, and the min-height still applies on top of it. */
function fitHeight(element: HTMLTextAreaElement) {
  element.style.minHeight = '0'
  element.style.height = 'auto'
  element.style.height = `${element.scrollHeight + element.offsetHeight - element.clientHeight}px`
  element.style.removeProperty('min-height')
}

/** Fits a textarea's height to its text, again whenever its width changes (the same text then wraps differently). */
export function useAutoHeight(ref: RefObject<HTMLTextAreaElement | null>, text: string) {
  useLayoutEffect(() => {
    if (ref.current) fitHeight(ref.current)
  }, [ref, text])
  useEffect(() => {
    const element = ref.current
    if (!element || typeof ResizeObserver === 'undefined') return
    let width = element.clientWidth
    const observer = new ResizeObserver(() => {
      if (element.clientWidth === width) return
      width = element.clientWidth
      fitHeight(element)
    })
    observer.observe(element)
    return () => observer.disconnect()
  }, [ref])
}
