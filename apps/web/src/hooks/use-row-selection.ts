import { type FocusEvent, type MouseEvent, type PointerEvent, useEffect, useMemo, useRef, useState } from 'react'
import { useShortcut } from '@/lib/shortcuts'

const isCheck = (element: Element | null): element is HTMLInputElement => element instanceof HTMLInputElement && element.type === 'checkbox'
/** A name that is not being edited, where Shift is about the row and not the text. */
const isIdleText = (element: Element) => element.matches('textarea') && element !== document.activeElement
const rowAt = ({ target }: { target: EventTarget }) => (target as Element).closest<HTMLElement>('[data-id]')?.dataset.id

/**
 * Works in a list as in that of issues: with keys, the pointer or both, on one row or on all that are selected. Each
 * row has its id as `data-id`, and a `RowCheck`. `ids` has to stay the same array until something in it changes.
 */
export function useRowSelection(ids: string[]) {
  const root = useRef<HTMLUListElement>(null)
  /** The row with the highlight, which keys act on. The pointer and the keyboard share it. */
  const [active, setActive] = useState<{ id: string; byKeyboard: boolean } | null>(null)
  const [chosen, setChosen] = useState<string[]>([])
  const selected = useMemo(() => ids.filter((id) => chosen.includes(id)), [ids, chosen])
  /** Where a range being selected began, and what was selected before. */
  const range = useRef<{ from: string; before: string[] } | null>(null)
  const pointer = useRef('')

  // Once the row with the highlight is gone, the next one has it.
  const [known, setKnown] = useState(ids)
  if (known !== ids) {
    setKnown(ids)
    if (active && !ids.includes(active.id)) {
      const at = known.indexOf(active.id)
      const next = [...known.slice(at + 1), ...known.slice(0, at).toReversed()].find((id) => ids.includes(id))
      setActive(next ? { ...active, id: next } : null)
    }
  }

  const rowOf = (id: string) => root.current?.querySelector<HTMLElement>(`[data-id="${CSS.escape(id)}"]`)

  const focusCheck = (id: string) => rowOf(id)?.querySelector<HTMLElement>('input[type="checkbox"]')?.focus({ preventScroll: true })

  // What had the focus can be gone, such as the row itself or a name that was saved.
  useEffect(() => {
    if (active?.byKeyboard && document.activeElement === document.body) focusCheck(active.id)
    // oxlint-disable-next-line react/exhaustive-deps
  }, [ids])

  function clear() {
    setChosen([])
    range.current = null
  }

  function toggle(id: string) {
    const before = selected.includes(id) ? selected.filter((one) => one !== id) : [...selected, id]
    setChosen(before)
    range.current = { from: id, before }
  }

  /** Selects everything from where the range began, on top of what was selected by then. */
  function selectTo(id: string) {
    if (!range.current || !ids.includes(range.current.from)) range.current = { from: active?.id ?? id, before: selected }
    const [from, to] = [ids.indexOf(range.current.from), ids.indexOf(id)].sort((a, b) => a - b)
    setChosen([...range.current.before, ...ids.slice(from, to + 1)])
  }

  function move(step: 1 | -1, isSelecting = false) {
    if (ids.length === 0) return false
    const at = active ? ids.indexOf(active.id) : -1
    const next = ids[at === -1 ? (step > 0 ? 0 : ids.length - 1) : Math.min(ids.length - 1, Math.max(0, at + step))]
    if (isSelecting) selectTo(next)
    else range.current = null
    setActive({ id: next, byKeyboard: true })
    focusCheck(next)
    rowOf(next)?.scrollIntoView({ block: 'nearest' })
  }

  useShortcut('next', () => move(1))
  useShortcut('previous', () => move(-1))
  useShortcut('selectNext', () => move(1, true))
  useShortcut('selectPrevious', () => move(-1, true))
  useShortcut('selectAll', () => {
    if (ids.length === 0) return false
    setChosen(ids)
    range.current = null
  })
  useShortcut('select', () => active !== null && toggle(active.id))
  useShortcut('back', () => {
    if (selected.length > 0) return clear()
    if (!active) return false
    setActive(null)
    if (isCheck(document.activeElement)) document.activeElement.blur()
  })

  // The bar for what is selected must not come up over the row that was just added to it.
  const isSelecting = selected.length > 0
  useEffect(() => {
    if (isSelecting && active?.byKeyboard) rowOf(active.id)?.scrollIntoView({ block: 'nearest' })
    // oxlint-disable-next-line react/exhaustive-deps
  }, [isSelecting])

  /** Also hears of rows that scroll under a pointer that stands still. Those must not take the highlight from the keyboard. */
  function onPointer(event: PointerEvent) {
    const at = `${event.clientX},${event.clientY}`
    const hasMoved = event.type === 'pointermove' && at !== pointer.current
    if (event.pointerType !== 'mouse' || (active?.byKeyboard && !hasMoved)) return
    pointer.current = at
    const id = rowAt(event)
    if (!id || (id === active?.id && !active.byKeyboard)) return
    setActive({ id, byKeyboard: false })
    const focused = document.activeElement
    if (isCheck(focused) && root.current?.contains(focused)) focused.blur()
  }

  return {
    active,
    selected,
    clear,
    /** The selection if there is one, otherwise the row with the highlight. */
    targets: () => (selected.length > 0 ? selected : active ? [active.id] : []),
    rowOf,
    listProps: {
      ref: root,
      onPointerMove: onPointer,
      onPointerOver: onPointer,
      onPointerLeave: () => setActive((current) => (current?.byKeyboard ? current : null)),
      onFocus(event: FocusEvent) {
        const id = rowAt(event)
        // Text fields always match, also when they were clicked.
        if (id && event.target.matches(':focus-visible:not(textarea)')) setActive({ id, byKeyboard: true })
      },
      onMouseDown(event: MouseEvent) {
        if (event.shiftKey && isIdleText(event.target as Element)) event.preventDefault()
      },
      onClick(event: MouseEvent) {
        const target = event.target as Element
        const id = rowAt(event)
        if (!id || target.closest('button')) return
        if (event.shiftKey && (!target.matches('textarea') || isIdleText(target))) selectTo(id)
        else if (isCheck(target)) toggle(id)
      },
    },
  }
}
