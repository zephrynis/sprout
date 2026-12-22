import { useEffect, type RefObject } from 'react'

/** Space kept between a floating calendar and the viewport's edges, and between it and its field. */
const VIEWPORT_MARGIN = 12
const POPOVER_GAP = 8
/** At and below this width the calendar is a bottom sheet (CSS), so it needs no placement. */
const SHEET_QUERY = '(max-width: 560px)'

/**
 * Keeps the date picker's calendar on screen. Arc's picker always drops the calendar below its field, which runs off
 * the bottom when the field sits low. When it opens, this measures it: below if it fits, else above if that fits,
 * else shifted to fit inside the viewport (keeping a 12px margin) with its height capped and the rest scrolling.
 * It also keeps the calendar inside the viewport sideways. Phones get a bottom sheet from CSS instead.
 */
export function useCalendarFit(root: RefObject<HTMLElement | null>, enabled: boolean) {
  useEffect(() => {
    const element = root.current
    if (!enabled || !element || typeof MutationObserver === 'undefined') return

    function reset(popover: HTMLElement) {
      delete popover.dataset.fit
      for (const property of ['top', 'left', 'right', 'max-height']) popover.style.removeProperty(property)
    }

    function fit() {
      const popover = element?.querySelector<HTMLElement>('[role="dialog"]')
      const anchor = popover?.offsetParent
      if (!popover || !(anchor instanceof HTMLElement)) return
      reset(popover)
      if (window.matchMedia(SHEET_QUERY).matches) return

      const viewport = { width: window.innerWidth, height: window.innerHeight }
      const field = anchor.getBoundingClientRect()
      // offsetHeight ignores the entrance animation's scale, so this is the settled size.
      const height = popover.offsetHeight
      const below = viewport.height - field.bottom - POPOVER_GAP - VIEWPORT_MARGIN
      const above = field.top - POPOVER_GAP - VIEWPORT_MARGIN

      if (height > below) {
        if (height <= above) {
          popover.dataset.fit = 'above'
        } else {
          // Neither side has room: sit as low as fits, never above the top margin, and scroll what is left.
          const room = viewport.height - 2 * VIEWPORT_MARGIN
          const top = Math.max(VIEWPORT_MARGIN, viewport.height - VIEWPORT_MARGIN - height)
          popover.dataset.fit = 'scroll'
          popover.style.top = `${top - field.top}px`
          if (height > room) popover.style.maxHeight = `${room}px`
        }
      }

      // Sideways: measured without the animation's transform by offset from the anchor.
      const left = field.left + popover.offsetLeft
      const right = left + popover.offsetWidth
      if (right > viewport.width - VIEWPORT_MARGIN) {
        popover.style.left = `${viewport.width - VIEWPORT_MARGIN - popover.offsetWidth - field.left}px`
        popover.style.right = 'auto'
      } else if (left < VIEWPORT_MARGIN) {
        popover.style.left = `${VIEWPORT_MARGIN - field.left}px`
        popover.style.right = 'auto'
      }
    }

    let open = false
    const observer = new MutationObserver(() => {
      const isOpen = element.querySelector('[role="dialog"]') !== null
      if (isOpen && !open) fit()
      open = isOpen
    })
    observer.observe(element, { childList: true, subtree: true })
    const onResize = () => open && fit()
    window.addEventListener('resize', onResize)
    return () => {
      observer.disconnect()
      window.removeEventListener('resize', onResize)
    }
  }, [root, enabled])
}
