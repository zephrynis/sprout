import { useEffect, useRef, useState, type KeyboardEvent, type PointerEvent } from 'react'

interface Options {
  /** localStorage key the chosen width is remembered under. */
  storageKey: string
  defaultWidth: number
  min: number
  max: number
}

const KEYBOARD_STEP = 16

function readStored(key: string) {
  try {
    const value = Number(localStorage.getItem(key))
    return Number.isFinite(value) && value > 0 ? value : null
  } catch {
    // Storage can be unavailable (private mode, blocked cookies); fall back to the default.
    return null
  }
}

/**
 * Width state for a panel with a drag handle on its right edge.
 * Spread `handleProps` onto the handle element; it supports dragging, arrow keys and double-click to reset.
 */
export function useResizableWidth({ storageKey, defaultWidth, min, max }: Options) {
  const clamp = (value: number) => Math.min(max, Math.max(min, value))
  const [width, setWidth] = useState(() => clamp(readStored(storageKey) ?? defaultWidth))
  const [dragging, setDragging] = useState(false)
  // How far from the panel's right edge the handle was grabbed, so that dragging does not jump.
  const grabOffset = useRef(0)

  useEffect(() => {
    try {
      localStorage.setItem(storageKey, String(width))
    } catch {
      // Not being able to remember the width is harmless.
    }
  }, [storageKey, width])

  function onPointerDown(event: PointerEvent<HTMLElement>) {
    const panel = event.currentTarget.parentElement
    if (event.button !== 0 || !panel) return
    event.preventDefault()
    grabOffset.current = event.clientX - panel.getBoundingClientRect().right
    // Capture the pointer so the drag keeps tracking outside the thin handle.
    event.currentTarget.setPointerCapture(event.pointerId)
    setDragging(true)
  }

  function onPointerMove(event: PointerEvent<HTMLElement>) {
    if (!dragging) return
    const panel = event.currentTarget.parentElement
    if (!panel) return
    const left = panel.getBoundingClientRect().left
    setWidth(clamp(Math.round(event.clientX - grabOffset.current - left)))
  }

  function onKeyDown(event: KeyboardEvent<HTMLElement>) {
    if (event.key === 'ArrowLeft') setWidth((current) => clamp(current - KEYBOARD_STEP))
    else if (event.key === 'ArrowRight') setWidth((current) => clamp(current + KEYBOARD_STEP))
    else if (event.key === 'Home') setWidth(min)
    else if (event.key === 'End') setWidth(max)
    else return
    event.preventDefault()
  }

  return {
    width,
    dragging,
    handleProps: {
      role: 'separator',
      tabIndex: 0,
      'aria-orientation': 'vertical',
      'aria-valuenow': width,
      'aria-valuemin': min,
      'aria-valuemax': max,
      onPointerDown,
      onPointerMove,
      onPointerUp: () => setDragging(false),
      onPointerCancel: () => setDragging(false),
      onDoubleClick: () => setWidth(clamp(defaultWidth)),
      onKeyDown,
    } as const,
  }
}
