import { PlusSignIcon } from '@hugeicons/core-free-icons'
import { Link, useRouter } from '@tanstack/react-router'
import { type DragEvent, type MouseEvent, useEffect, useMemo, useRef, useState } from 'react'
import { commands } from '@/components/commands/commands'
import { Avatar } from '@/components/ui/avatar/avatar'
import { Icon } from '@/components/ui/lib/icons'
import { Tooltip } from '@/components/ui/tooltip/tooltip'
import { formatDeadline } from '@/lib/dates'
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
  isDragged,
  onDragStart,
  onDragEnd,
}: {
  issue: Issue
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
      data-dragging={isDragged || undefined}
      draggable
      onDragStart={(event) => {
        event.dataTransfer.effectAllowed = 'move'
        event.dataTransfer.setData('text/plain', issue.key)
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

  /** Keys are for the card with the focus, or else the one under the pointer. */
  function target() {
    const hovered = root.current?.querySelectorAll('[data-id]:hover')[0]
    return issueAt(root.current?.contains(document.activeElement) ? document.activeElement : null) ?? issueAt(hovered)
  }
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

  /** Anything else that is dragged over the page, such as a file, is left to the browser. */
  function dropTarget(statusId: string) {
    if (!dragged) return {}
    return {
      onDragOver: (event: DragEvent) => {
        event.preventDefault()
        event.dataTransfer.dropEffect = 'move'
        setOverId(statusId)
      },
      onDragLeave: (event: DragEvent) => {
        // Moving onto a card inside the column also leaves the column's own element.
        if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setOverId(null)
      },
      onDrop: (event: DragEvent) => {
        event.preventDefault()
        if (dragged.statusId !== statusId) change([{ issue: dragged, patch: { statusId } }], `status of ${dragged.key}`)
        endDrag()
      },
    }
  }

  return (
    <div ref={root} className={styles.board} onClickCapture={onClick}>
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
