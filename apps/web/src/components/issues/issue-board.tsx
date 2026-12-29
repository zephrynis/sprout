import { PlusSignIcon } from '@hugeicons/core-free-icons'
import { Link, useRouter } from '@tanstack/react-router'
import { type DragEvent, type FocusEvent, type MouseEvent, type PointerEvent, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { commands } from '@/components/commands/commands'
import { Avatar } from '@/components/ui/avatar/avatar'
import { Icon } from '@/components/ui/lib/icons'
import { Tooltip } from '@/components/ui/tooltip/tooltip'
import { formatDeadline } from '@/lib/dates'
import { useShortcut } from '@/lib/shortcuts'
import { useStatuses } from '@/lib/sync'
import type { Issue, ListedIssue } from '@/lib/types'
import { useChangeIssues } from './change-issues'
import styles from './issue-board.module.css'
import type { IssueField } from './issue-fields'
import { type IssueSort, PRIORITY_LABEL, PriorityGlyph, StatusGlyph, isOverdue, sortIssues } from './issue-meta'
import { UnassignedMark } from './issue-pickers'
import pickerStyles from './issue-pickers.module.css'
import { endTrail, startTrail } from './issue-trail'
import { useIssueAddress } from './new-issues'
import { useIssueShortcuts } from './use-issue-shortcuts'

/** Marks what is dragged as a card. Files, text and links that are dragged over the board do not have it. */
const CARD_TYPE = 'application/x-sprout-issue'

/** The first two labels, and a count of the rest. */
function Labels({ labels }: { labels: ListedIssue['labels'] }) {
  if (labels.length === 0) return null
  const shown = labels.slice(0, 2)
  const names = labels.map((label) => label.name).join(', ')
  return (
    <span className={styles.labels} title={names}>
      <span className={styles.srOnly}>Labels: {names}</span>
      {shown.map((label) => (
        <span key={label.id} className={styles.label} aria-hidden="true">
          {label.name}
        </span>
      ))}
      {labels.length > shown.length && (
        <span className={styles.more} aria-hidden="true">
          +{labels.length - shown.length}
        </span>
      )}
    </span>
  )
}

/** Its buttons open the same menus as those of the list's rows, through `data-field`. */
function Card({
  issue,
  isActive,
  isDragged,
  onDragStart,
  onDragEnd,
}: {
  issue: Issue
  /** Whether the keyboard is on it. The command menu gives the focus back to the card that says so. */
  isActive: boolean
  isDragged: boolean
  onDragStart: () => void
  onDragEnd: () => void
}) {
  const address = useIssueAddress(issue)
  const overdue = isOverdue(issue)
  const due = issue.deadline ? formatDeadline(issue.deadline) : null
  const priority = PRIORITY_LABEL[issue.priority]
  const assignee = issue.assignee?.name ?? 'Unassigned'
  return (
    <li
      className={styles.card}
      data-id={issue.id}
      data-active={isActive ? 'keyboard' : undefined}
      data-dragging={isDragged || undefined}
      draggable
      onDragStart={(event) => {
        event.dataTransfer.effectAllowed = 'move'
        event.dataTransfer.setData('text/plain', issue.key)
        event.dataTransfer.setData(CARD_TYPE, issue.id)
        onDragStart()
      }}
      onDragEnd={onDragEnd}
    >
      <div className={styles.cardHead}>
        <span className={styles.key}>{issue.key}</span>
        {/* Changes the status without dragging, for keyboards and touch screens. */}
        <button type="button" data-field="status" aria-haspopup="dialog" className={pickerStyles.cellButton} aria-label={`Status: ${issue.statusName}. Change status`} title={`${issue.statusName} · S to change`}>
          <StatusGlyph status={issue.status} />
        </button>
      </div>
      {/* The link's ::after covers the whole card. A link can be dragged by itself, which would drag its address. */}
      <Link to="/issues/$issueKey" params={{ issueKey: address }} className={styles.title} draggable={false}>
        {issue.title}
      </Link>
      <Labels labels={issue.labels} />
      <div className={styles.cardFoot}>
        <button type="button" data-field="priority" aria-haspopup="dialog" className={pickerStyles.cellButton} aria-label={`Priority: ${priority}. Change priority`} title={`${priority} · P to change`}>
          <PriorityGlyph priority={issue.priority} />
        </button>
        {due && (
          <span className={styles.due} data-overdue={overdue || undefined}>
            {overdue ? `Overdue · ${due}` : due}
          </span>
        )}
        <button
          type="button"
          data-field="assignee"
          aria-haspopup="dialog"
          className={`${pickerStyles.cellButton} ${pickerStyles.assigneeButton} ${styles.assignee}`}
          aria-label={`Assignee: ${assignee}. Change assignee`}
          title={`${assignee} · A to change`}
        >
          {issue.assignee ? <Avatar name={issue.assignee.name} size="sm" className={pickerStyles.avatar} /> : <UnassignedMark />}
        </button>
      </div>
    </li>
  )
}

/** Issues in a column per status, in workflow order. Dragging a card to another column changes its status. */
export function IssueBoard({
  issues,
  sort = 'priority',
  shownStatuses,
  onCreate,
}: {
  issues: Issue[]
  /** The order within each column. */
  sort?: IssueSort
  /** The statuses to show a column for, by id or category as in the filters. None means all of them. */
  shownStatuses: string[]
  /** Called by a column's "+" button. */
  onCreate: (statusId: string) => void
}) {
  const router = useRouter()
  const root = useRef<HTMLDivElement>(null)
  const statuses = useStatuses()
  // Shows a change at once and can undo it. One that cannot be saved is taken back with a message, wherever someone is by then.
  const { change } = useChangeIssues()
  const [draggedId, setDraggedId] = useState<string | null>(null)
  const [overId, setOverId] = useState<string | null>(null)
  const dragged = issues.find((issue) => issue.id === draggedId)
  /** The card that the keyboard is on, which shows that it has the focus. It stays the one while a menu is open for it. */
  const [activeId, setActiveId] = useState<string | null>(null)
  const pointer = useRef('')

  const columns = useMemo(
    () =>
      (statuses ?? [])
        .filter(({ id, category }) => shownStatuses.length === 0 || shownStatuses.includes(id) || shownStatuses.includes(category))
        .map((status) => ({ status, cards: sortIssues(issues.filter((issue) => issue.statusId === status.id), sort) })),
    [statuses, shownStatuses, issues, sort],
  )

  const cardOf = (id: string) => root.current?.querySelector<HTMLElement>(`[data-id="${CSS.escape(id)}"]`)
  const issueAt = (element: Element | null | undefined) => {
    const id = element?.closest<HTMLElement>('[data-id]')?.dataset.id
    return issues.find((issue) => issue.id === id)
  }

  /**
   * Keys are for the card that the keyboard is on, or else the one under the pointer. A card can also have the focus
   * without showing it, after a click. That one does not count, as nobody would see what the key is about to change.
   */
  function target() {
    const focused = root.current?.contains(document.activeElement) ? issueAt(document.activeElement) : undefined
    if (focused && focused.id === activeId) return focused
    return issueAt(root.current?.querySelector('[data-id]:hover'))
  }

  /** Goes through the cards column by column, from the one with the focus, or else from the first or last. */
  function move(step: 1 | -1) {
    const order = columns.flatMap(({ cards }) => cards)
    if (order.length === 0) return false
    const from = activeId ?? (root.current?.contains(document.activeElement) ? issueAt(document.activeElement)?.id : undefined)
    const at = order.findIndex(({ id }) => id === from)
    const next = at === -1 ? (step > 0 ? 0 : order.length - 1) : Math.min(order.length - 1, Math.max(0, at + step))
    const card = cardOf(order[next].id)
    card?.querySelector('a')?.focus({ preventScroll: true })
    card?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
    setActiveId(order[next].id)
  }

  useShortcut('next', () => move(1))
  useShortcut('previous', () => move(-1))
  useShortcut('open', () => {
    const issue = target()
    if (!issue) return false
    cardOf(issue.id)?.querySelector('a')?.click()
  })
  useShortcut('back', () => {
    if (!activeId) return false
    setActiveId(null)
    if (root.current?.contains(document.activeElement)) (document.activeElement as HTMLElement).blur()
  })
  useIssueShortcuts(
    () => [target() ?? []].flat(),
    (field) => {
      const issue = target()
      const card = issue && cardOf(issue.id)
      return card && (card.querySelector(`[data-field="${field}"]`) ?? card)
    },
  )

  // Coming back from an issue, the board is where it was.
  useEffect(() => {
    const near = endTrail(router.history.location.state.__TSR_index).find(cardOf)
    if (!near) return
    requestAnimationFrame(() => {
      const card = cardOf(near)
      card?.querySelector('a')?.focus({ preventScroll: true })
      card?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
    })
    // Only when the board appears.
    // oxlint-disable-next-line react/exhaustive-deps
  }, [])

  // A card in another column is a new element, and the focus was in the old one. It goes along with the issue, whoever
  // moved that, or to the nearest card if the issue is no longer shown.
  const before = useRef(columns)
  useLayoutEffect(() => {
    const old = before.current
    before.current = columns
    if (old === columns || !activeId) return
    const shown = new Set(columns.flatMap(({ cards }) => cards.map(({ id }) => id)))
    let next: string | undefined = activeId
    if (!shown.has(activeId)) {
      const nearest = (cards: Issue[]) => {
        const at = cards.findIndex(({ id }) => id === activeId)
        return [...cards.slice(at + 1), ...cards.slice(0, Math.max(0, at)).toReversed()].find(({ id }) => shown.has(id))?.id
      }
      const column = old.find(({ cards }) => cards.some(({ id }) => id === activeId))
      next = nearest(column?.cards ?? []) ?? nearest(old.flatMap(({ cards }) => cards))
      setActiveId(next ?? null)
    }
    // While a menu is open the focus is in there, and comes back once that has closed.
    if (next && document.activeElement === document.body) cardOf(next)?.querySelector('a')?.focus({ preventScroll: true })
    // The rest is new each time it is drawn, but only the cards matter.
    // oxlint-disable-next-line react/exhaustive-deps
  }, [columns])

  function onFocus(event: FocusEvent) {
    if (event.target.matches(':focus-visible')) setActiveId(issueAt(event.target)?.id ?? null)
  }

  function onBlur(event: FocusEvent) {
    // The whole window lost the focus, and will give it back to the same element.
    if (document.activeElement === event.target) return
    if (!event.relatedTarget?.closest('[role="dialog"]')) setActiveId(null)
  }

  /** The pointer takes over from the keyboard once it moves to another card. One that scrolls under it does not count. */
  function onPointerMove(event: PointerEvent) {
    const at = `${event.clientX},${event.clientY}`
    if (event.pointerType !== 'mouse' || at === pointer.current) return
    pointer.current = at
    const issue = issueAt(event.target as Element)
    const focused = document.activeElement
    if (!issue) return
    if (activeId && activeId !== issue.id) setActiveId(null)
    if (root.current?.contains(focused) && issueAt(focused)?.id !== issue.id) (focused as HTMLElement).blur()
  }

  function onClick(event: MouseEvent) {
    const element = event.target as Element
    const issue = issueAt(element)
    if (!issue) return
    const field = element.closest<HTMLElement>('button[data-field]')
    if (field) commands.set({ issues: [issue], field: field.dataset.field as IssueField, anchor: field })
    else if (element.closest('a') && !event.metaKey && !event.ctrlKey && !event.shiftKey) {
      const ids = columns.flatMap(({ cards }) => cards.map(({ id }) => id))
      startTrail({ ids, index: router.history.location.state.__TSR_index, last: issue.id })
    }
  }

  function endDrag() {
    setDraggedId(null)
    setOverId(null)
  }

  // A card that changes column while it is dragged is a new element, and the browser tells the old one that the drag has
  // ended. During a drag there are no pointer events, so the next one without a button held, or a new press, says so too.
  useEffect(() => {
    if (!draggedId) return
    const onPointer = (event: globalThis.PointerEvent) => {
      if (event.type === 'pointerdown' || event.buttons === 0) endDrag()
    }
    window.addEventListener('pointermove', onPointer)
    window.addEventListener('pointerdown', onPointer)
    return () => {
      window.removeEventListener('pointermove', onPointer)
      window.removeEventListener('pointerdown', onPointer)
    }
  }, [draggedId])

  /** Anything else that is dragged over the page, such as a file, is left to the browser. */
  function dropTarget(statusId: string) {
    if (!dragged) return {}
    return {
      onDragOver: (event: DragEvent) => {
        if (!event.dataTransfer.types.includes(CARD_TYPE)) return
        event.preventDefault()
        event.dataTransfer.dropEffect = 'move'
        setOverId(statusId)
      },
      onDragLeave: (event: DragEvent) => {
        // Moving onto a card inside the column also leaves the column's own element.
        if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setOverId(null)
      },
      onDrop: (event: DragEvent) => {
        if (!event.dataTransfer.types.includes(CARD_TYPE)) return
        event.preventDefault()
        // It can also be a card of a board in another window.
        if (event.dataTransfer.getData(CARD_TYPE) === dragged.id && dragged.statusId !== statusId) change([{ issue: dragged, patch: { statusId } }], `status of ${dragged.key}`)
        endDrag()
      },
    }
  }

  return (
    <div ref={root} className={styles.board} onFocus={onFocus} onBlur={onBlur} onPointerMove={onPointerMove} onClickCapture={onClick}>
      {columns.map(({ status: { id, name, category }, cards }) => (
        <section
          key={id}
          className={styles.column}
          aria-labelledby={`column-${id}`}
          data-over={(overId === id && dragged && dragged.statusId !== id) || undefined}
          {...dropTarget(id)}
        >
          <div className={styles.columnHead}>
            <StatusGlyph status={category} />
            <h2 id={`column-${id}`} className={styles.columnTitle} title={name}>
              {name}
            </h2>
            <span className={styles.columnCount}>{cards.length}</span>
            <Tooltip content={`New issue in ${name}`}>
              <button type="button" className={styles.columnAdd} aria-label={`New issue in ${name}`} onClick={() => onCreate(id)}>
                <Icon icon={PlusSignIcon} size={16} />
              </button>
            </Tooltip>
          </div>
          <ul className={styles.cards}>
            {cards.map((issue) => (
              <Card
                key={issue.id}
                issue={issue}
                isActive={issue.id === activeId}
                isDragged={issue.id === draggedId}
                onDragStart={() => setDraggedId(issue.id)}
                onDragEnd={endDrag}
              />
            ))}
          </ul>
        </section>
      ))}
    </div>
  )
}

/** Placeholder columns. */
export function IssueBoardLoading() {
  return (
    <div className={styles.loading} aria-busy="true" aria-label="Loading issues">
      <div className={styles.board} aria-hidden="true">
        {[3, 4, 2, 3].map((cards, column) => (
          <div key={column} className={styles.column}>
            <div className={styles.columnHead}>
              <span className={styles.placeholder} style={{ width: 88 }} />
            </div>
            <ul className={styles.cards}>
              {Array.from({ length: cards }, (_, index) => (
                <li key={index} className={`${styles.card} ${styles.cardPlaceholder}`}>
                  <span className={styles.placeholder} style={{ width: 44 }} />
                  <span className={styles.placeholder} style={{ width: `${55 + ((index * 23 + column * 11) % 34)}%` }} />
                </li>
              ))}
            </ul>
          </div>
        ))}
      </div>
    </div>
  )
}
