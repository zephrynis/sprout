import { type RefObject, useLayoutEffect } from 'react'

/** Between what floats and the line it belongs to, and between it and the edges of the window. */
const GAP = 6

export interface Line {
  left: number
  top: number
  bottom: number
}

/**
 * Shows an element over everything else, including the dialog it may be in, beside a line of text. Where there is no
 * room it goes to the other side of it.
 */
export function useFloat(element: RefObject<HTMLElement | null>, isOpen: boolean, side: 'above' | 'below', findLine: () => Line) {
  useLayoutEffect(() => {
    const floating = element.current
    if (!isOpen || !floating) return
    if (!floating.matches(':popover-open')) floating.showPopover()
    function place() {
      const { left, top, bottom } = findLine()
      const { offsetWidth: width, offsetHeight: height } = floating!
      // What a phone's keyboard leaves visible.
      const { offsetTop, height: visible } = window.visualViewport!
      const above = top - GAP - height
      const below = bottom + GAP
      const fitsAbove = above >= offsetTop + GAP
      const fitsBelow = below + height + GAP <= offsetTop + visible
      const isAbove = side === 'above' ? fitsAbove || !fitsBelow : !fitsBelow
      floating!.style.top = `${Math.max(offsetTop + GAP, isAbove ? above : below)}px`
      floating!.style.left = `${Math.max(GAP, Math.min(left, window.innerWidth - width - GAP))}px`
    }
    place()
    const observer = new ResizeObserver(place)
    observer.observe(floating)
    window.addEventListener('scroll', place, true)
    window.addEventListener('resize', place)
    return () => {
      observer.disconnect()
      window.removeEventListener('scroll', place, true)
      window.removeEventListener('resize', place)
    }
  })
}
