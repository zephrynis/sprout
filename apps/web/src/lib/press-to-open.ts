import type { MouseEvent } from 'react'

const isPlain = (event: MouseEvent) =>
  event.button === 0 && !event.metaKey && !event.ctrlKey && !event.shiftKey && !event.altKey

/**
 * For links that only lead somewhere: they open when the mouse button goes down, not when it comes up again, which is
 * about a tenth of a second sooner. `onOpen` is called as they do.
 */
export const pressToOpen = (onOpen?: () => void) => ({
  onMouseDown(event: MouseEvent<HTMLElement>) {
    if (!isPlain(event)) return
    // What is being written somewhere is saved when it loses the focus, which would come too late.
    if (document.activeElement instanceof HTMLElement) document.activeElement.blur()
    event.currentTarget.click()
  },
  onClick(event: MouseEvent<HTMLElement>) {
    // The click that follows the press has nothing left to do. The press itself and Enter count no presses.
    if (event.detail > 0 && isPlain(event)) event.preventDefault()
    else onOpen?.()
  },
})
