import { Cancel01Icon, Tag01Icon, UserIcon } from '@hugeicons/core-free-icons'
import { Link, useRouter } from '@tanstack/react-router'
import {
  type FocusEvent,
  type MouseEvent,
  type PointerEvent,
  createContext,
  memo,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react'
import { commands } from '@/components/commands/commands'
import { Avatar } from '@/components/ui/avatar/avatar'
import { Keys } from '@/components/ui/keys'
import { Icon } from '@/components/ui/lib/icons'
import { useShortcut } from '@/lib/shortcuts'
import { type Store, createStore, useStore } from '@/lib/store'
import type { Issue } from '@/lib/types'
import type { IssueField } from './issue-fields'
import { IssueList, IssueRowLayout, groupIssues, useFoldedGroups } from './issue-list'
import listStyles from './issue-list.module.css'
import { type IssueSort, PRIORITY_LABEL, PriorityGlyph, StatusGlyph } from './issue-meta'
import { UnassignedMark } from './issue-pickers'
import pickerStyles from './issue-pickers.module.css'
import { endTrail, startTrail } from './issue-trail'
import { useIssueAddress } from './new-issues'
import styles from './issue-work-list.module.css'
import { useIssueShortcuts } from './use-issue-shortcuts'

/** Rows go by the ids of their issues. */
interface Cursor {
  /** The row with the highlight, which keys act on. The pointer and the keyboard share it. */
  active: string | null
  /** Whether a key put it there. Then that row has the focus, too. */
  byKeyboard: boolean
  selected: ReadonlySet<string>
}
const NOTHING: ReadonlySet<string> = new Set()

const CursorContext = createContext<Store<Cursor> | null>(null)

/** Each row only listens to what is about itself, so that moving the highlight draws two rows and not the list. */
const WorkRow = memo(function WorkRow({ issue }: { issue: Issue }) {
  const cursor = useContext(CursorContext)!
  const active = useStore(cursor, (state) => (state.active !== issue.id ? undefined : state.byKeyboard ? 'keyboard' : 'pointer'))
  const isSelected = useStore(cursor, (state) => state.selected.has(issue.id))
  const address = useIssueAddress(issue)
  const priority = PRIORITY_LABEL[issue.priority]
  const assignee = issue.assignee?.name ?? 'Unassigned'
  return (
    <IssueRowLayout
      issue={issue}
      data-id={issue.id}
      data-active={active}
      data-selected={isSelected || undefined}
      check={
        <input type="checkbox" readOnly tabIndex={-1} checked={isSelected} aria-label={`Select ${issue.key}`} className={styles.check} />
      }
      priority={
        <button type="button" data-field="priority" aria-haspopup="dialog" className={pickerStyles.cellButton} aria-label={`Priority: ${priority}. Change priority`} title={`${priority} · P to change`}>
          <PriorityGlyph priority={issue.priority} />
        </button>
      }
      status={
        <button type="button" data-field="status" aria-haspopup="dialog" className={pickerStyles.cellButton} aria-label={`Status: ${issue.statusName}. Change status`} title={`${issue.statusName} · S to change`}>
          <StatusGlyph status={issue.status} />
        </button>
      }
      assignee={
        <button
          type="button"
          data-field="assignee"
          aria-haspopup="dialog"
          className={`${pickerStyles.cellButton} ${pickerStyles.assigneeButton}`}
          aria-label={`Assignee: ${assignee}. Change assignee`}
          title={`${assignee} · A to change`}
        >
          {issue.assignee ? <Avatar name={issue.assignee.name} size="sm" className={pickerStyles.avatar} /> : <UnassignedMark />}
        </button>
      }
      link={
        <Link to="/issues/$issueKey" params={{ issueKey: address }} className={listStyles.issueTitle}>
          {issue.title}
        </Link>
      }
    />
  )
})

function SelectionBar({ issues, onClear }: { issues: Issue[]; onClear: () => void }) {
  return (
    <div className={styles.dock}>
      <div className={styles.bar} role="toolbar" aria-label="Selected issues">
        <span className={styles.count} aria-live="polite">
          {issues.length} selected
        </span>
        <button type="button" data-field="status" aria-haspopup="dialog">
          <StatusGlyph status="todo" />
          <span className={styles.text}>Status</span>
        </button>
        <button type="button" data-field="priority" aria-haspopup="dialog">
          <PriorityGlyph priority="high" />
          <span className={styles.text}>Priority</span>
        </button>
        <button type="button" data-field="assignee" aria-haspopup="dialog">
          <Icon icon={UserIcon} />
          <span className={styles.text}>Assignee</span>
        </button>
        <button type="button" data-field="labels" aria-haspopup="dialog">
          <Icon icon={Tag01Icon} />
          <span className={styles.text}>Labels</span>
        </button>
        <button type="button" onClick={() => commands.set({ issues })}>
          More
          <span className={styles.keys}>
            <Keys id="commands" />
          </span>
        </button>
        <button type="button" aria-label="Clear selection" className={styles.clear} onClick={onClear}>
          <Icon icon={Cancel01Icon} />
        </button>
      </div>
    </div>
  )
}

/**
 * Issues in status groups, to work in: with keys, the pointer or both, on one issue or on all that are selected.
 */
export function IssueWorkList({
  issues,
  heading,
  sort = 'priority',
  onCreate,
}: {
  issues: Issue[]
  heading?: 'h2' | 'h3'
  /** The order within each group. */
  sort?: IssueSort
  /** Called by a group's "+" button. */
  onCreate: (statusId: string) => void
}) {
  const router = useRouter()
  const root = useRef<HTMLDivElement>(null)
  const [cursor] = useState(() => createStore<Cursor>({ active: null, byKeyboard: false, selected: NOTHING }))
  const groups = useMemo(() => groupIssues(issues, sort), [issues, sort])
  const { folded, toggle: toggleGroup } = useFoldedGroups()
  const order = useMemo(() => groups.filter(([{ statusId }]) => !folded.includes(statusId)).flat(), [groups, folded])
  const selection = useStore(cursor, (state) => state.selected)
  const selected = useMemo(() => order.filter(({ id }) => selection.has(id)), [order, selection])
  /** Where a range being selected began, and what was selected before. */
  const range = useRef<{ from: string; before: ReadonlySet<string> } | null>(null)
  const pointer = useRef('')

  const indexOf = (id: string | null) => order.findIndex((issue) => issue.id === id)
  const rowOf = (id: string | null) => (id ? root.current?.querySelector<HTMLElement>(`[data-id="${CSS.escape(id)}"]`) : null)

  function focusRow(id: string) {
    const row = rowOf(id)
    if (!row) return
    row.querySelector('a')?.focus({ preventScroll: true })
    row.scrollIntoView({ block: 'nearest' })
  }

  function activate(id: string, byKeyboard: boolean) {
    const state = cursor.get()
    if (state.active !== id || state.byKeyboard !== byKeyboard) cursor.set({ ...state, active: id, byKeyboard })
    if (byKeyboard) focusRow(id)
    else if (root.current?.contains(document.activeElement)) (document.activeElement as HTMLElement).blur()
  }

  const select = (ids: ReadonlySet<string>) => cursor.set({ ...cursor.get(), selected: ids })

  function clearSelection() {
    select(NOTHING)
    range.current = null
  }

  function toggle(id: string) {
    const { selected: some } = cursor.get()
    const before = some.has(id) ? new Set([...some].filter((one) => one !== id)) : new Set([...some, id])
    select(before)
    range.current = { from: id, before }
  }

  /** Selects everything from where the range began, on top of what was selected by then. */
  function selectTo(id: string) {
    if (!range.current || indexOf(range.current.from) === -1) {
      range.current = { from: cursor.get().active ?? id, before: cursor.get().selected }
    }
    const ends = [indexOf(range.current.from), indexOf(id)].sort((a, b) => a - b)
    select(new Set([...range.current.before, ...order.slice(Math.max(0, ends[0]), ends[1] + 1).map((issue) => issue.id)]))
  }

  function move(step: 1 | -1, isSelecting = false) {
    if (order.length === 0) return false
    const at = indexOf(cursor.get().active)
    const next = at === -1 ? (step > 0 ? 0 : order.length - 1) : Math.min(order.length - 1, Math.max(0, at + step))
    if (isSelecting) selectTo(order[next].id)
    else range.current = null
    activate(order[next].id, true)
  }

  /** The selection if there is one, otherwise the row with the highlight. */
  function targets() {
    if (selected.length > 0) return selected
    const at = indexOf(cursor.get().active)
    return at === -1 ? [] : [order[at]]
  }

  useShortcut('next', () => move(1))
  useShortcut('previous', () => move(-1))
  useShortcut('selectNext', () => move(1, true))
  useShortcut('selectPrevious', () => move(-1, true))
  useShortcut('selectAll', () => select(new Set(order.map(({ id }) => id))))
  useShortcut('select', () => {
    const { active } = cursor.get()
    if (!active) return false
    toggle(active)
  })
  useShortcut('open', () => {
    const row = rowOf(cursor.get().active)
    if (!row) return false
    row.querySelector('a')?.click()
  })
  useShortcut('back', () => {
    const { active, selected: some } = cursor.get()
    if (some.size > 0) clearSelection()
    else if (active) {
      cursor.set({ active: null, byKeyboard: false, selected: NOTHING })
      ;(document.activeElement as HTMLElement | null)?.blur()
    } else return false
  })
  useIssueShortcuts(targets, (field) => {
    const near = selected.length > 0 ? root.current?.querySelector('[role="toolbar"]') : rowOf(cursor.get().active)
    return near && (near.querySelector(`[data-field="${field}"]`) ?? near.querySelector('a') ?? near)
  })

  // Coming back from an issue, the list is where it was, with the highlight on that issue.
  useEffect(() => {
    const near = endTrail(router.history.location.state.__TSR_index).find((id) => indexOf(id) !== -1)
    if (near) requestAnimationFrame(() => activate(near, true))
    // Only when the list appears.
    // oxlint-disable-next-line react/exhaustive-deps
  }, [])

  // When a change takes the highlighted issue to another group, the highlight stays for the next one. When the list
  // changes for what is typed or picked somewhere else, such as in the search, it starts over.
  const before = useRef(order)
  useLayoutEffect(() => {
    const old = before.current
    before.current = order
    if (old === order) return
    const statuses = new Map(order.map((issue) => [issue.id, issue.statusId]))
    // What is no longer listed is no longer selected: nobody would see that the next change is for it as well.
    const { active, byKeyboard, selected: some } = cursor.get()
    const kept = new Set([...some].filter((id) => statuses.has(id)))
    if (kept.size < some.size) select(kept)
    const at = old.findIndex((issue) => issue.id === active)
    if (at === -1) return
    const focused = document.activeElement
    const isElsewhere = focused !== document.body && !root.current?.contains(focused)
    if (isElsewhere && !focused?.closest('[role="dialog"]')) return cursor.set({ ...cursor.get(), active: null })
    const left = old[at]
    const stays = (issue: Issue) => statuses.get(issue.id) === issue.statusId
    const staysNear = (issue: Issue) => stays(issue) && issue.statusId === left.statusId
    let next: Issue | undefined = left
    // What is selected keeps the highlight where it goes, as more may be done to it.
    if (kept.size > 0 ? !statuses.has(left.id) : !stays(left)) {
      const [below, above] = [old.slice(at + 1), old.slice(0, at).toReversed()]
      next = below.find(staysNear) ?? above.find(staysNear) ?? below.find(stays) ?? above.find(stays)
    }
    if (next && next.id !== active) cursor.set({ ...cursor.get(), active: next.id })
    // Someone else's change must not scroll the list back to the highlight. Where a menu made this one, the focus
    // follows once that has closed.
    const now = order.findIndex((issue) => issue.id === active)
    const hasMoved = next?.id !== active || (now !== at && order[now] !== old[at])
    // Whoever folds a group with a key stays on its head.
    const isOnHead = focused?.closest('h2, h3')
    if (next && hasMoved && byKeyboard && !isElsewhere && !isOnHead) focusRow(next.id)
    // The rest is new each time it is drawn, but only the order matters.
    // oxlint-disable-next-line react/exhaustive-deps
  }, [order])

  // The bar for what is selected must not come up over the row that was just added to it.
  const isSelecting = selected.length > 0
  useLayoutEffect(() => {
    const { active, byKeyboard } = cursor.get()
    if (isSelecting && byKeyboard) rowOf(active)?.scrollIntoView({ block: 'nearest' })
    // oxlint-disable-next-line react/exhaustive-deps
  }, [isSelecting])

  function rowAt(event: { target: EventTarget }) {
    return (event.target as Element).closest<HTMLElement>('[data-id]')?.dataset.id
  }

  /** Also hears of rows that scroll under a pointer that stands still. Those must not take the highlight from the keyboard. */
  function onPointer(event: PointerEvent) {
    const at = `${event.clientX},${event.clientY}`
    const hasMoved = event.type === 'pointermove' && at !== pointer.current
    if (event.pointerType !== 'mouse' || (cursor.get().byKeyboard && !hasMoved)) return
    pointer.current = at
    const id = rowAt(event)
    if (id && (id !== cursor.get().active || cursor.get().byKeyboard)) activate(id, false)
  }

  function onPointerLeave() {
    const state = cursor.get()
    if (state.active && !state.byKeyboard && !commands.get()) cursor.set({ ...state, active: null })
  }

  function onFocus(event: FocusEvent) {
    const id = rowAt(event)
    // Only the highlight follows: moving the focus as well would keep Tab from leaving the row.
    if (id && (event.target as Element).matches(':focus-visible')) cursor.set({ ...cursor.get(), active: id, byKeyboard: true })
  }

  function onClick(event: MouseEvent) {
    const target = event.target as Element
    const field = target.closest<HTMLElement>('button[data-field]')
    const id = rowAt(event)
    if (event.shiftKey && id && !field) {
      // The box ticks itself.
      if (!target.matches('input')) event.preventDefault()
      selectTo(id)
    } else if (id && target.matches('input')) {
      toggle(id)
    } else if (field) {
      const issue = order[indexOf(id ?? null)]
      const isOfSelection = !issue || cursor.get().selected.has(issue.id)
      commands.set({ issues: isOfSelection ? selected : [issue], field: field.dataset.field as IssueField, anchor: field })
    } else if (id && target.closest('a') && !event.metaKey && !event.ctrlKey) {
      startTrail({ ids: order.map((issue) => issue.id), index: router.history.location.state.__TSR_index, last: id })
    }
  }

  function onContextMenu(event: MouseEvent) {
    const id = rowAt(event)
    if (!id || event.shiftKey) return
    event.preventDefault()
    const issue = order[indexOf(id)]
    const { selected: some } = cursor.get()
    cursor.set({ active: id, byKeyboard: false, selected: some })
    commands.set({ issues: some.has(id) ? selected : [issue], anchor: { x: event.clientX, y: event.clientY } })
  }

  return (
    <CursorContext value={cursor}>
      <div
        ref={root}
        className={styles.root}
        data-selecting={isSelecting || undefined}
        onPointerMove={onPointer}
        onPointerOver={onPointer}
        onPointerLeave={onPointerLeave}
        onFocus={onFocus}
        onClickCapture={onClick}
        onContextMenu={onContextMenu}
      >
        <IssueList groups={groups} heading={heading} Row={WorkRow} folded={folded} onToggle={toggleGroup} onCreate={onCreate} />
        {isSelecting && <SelectionBar issues={selected} onClear={clearSelection} />}
      </div>
    </CursorContext>
  )
}
