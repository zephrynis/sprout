import { PlusSignIcon } from '@hugeicons/core-free-icons'
import { Link } from '@tanstack/react-router'
import { AnimatePresence, motion } from 'motion/react'
import { type DragEvent, useState } from 'react'
import { Icon } from '@/components/ui/lib/icons'
import { rowMotion } from '@/components/ui/row-motion'
import { Tooltip } from '@/components/ui/tooltip/tooltip'
import type { IssuePatch } from '@/lib/api/client'
import { useUpdateListedIssue } from '@/lib/api/queries'
import { formatDeadline } from '@/lib/dates'
import type { Issue, IssueStatus } from '@/lib/types'
import styles from './issue-board.module.css'
import { ISSUE_STATUS_LABEL, ISSUE_STATUS_ORDER, StatusGlyph, type IssueSort, isOverdue, sortIssues } from './issue-meta'
import { AssigneePicker, PriorityPicker, StatusPicker } from './issue-pickers'

/** The first two labels, and a count of the rest. */
function Labels({ labels }: { labels: Issue['labels'] }) {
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

function Card({
  issue,
  dragging,
  onChange,
  onDragStart,
  onDragEnd,
}: {
  issue: Issue
  dragging: boolean
  onChange: (patch: IssuePatch) => void
  onDragStart: () => void
  onDragEnd: () => void
}) {
  const overdue = isOverdue(issue)
  const due = issue.deadline ? formatDeadline(issue.deadline) : null
  return (
    <motion.li {...rowMotion}>
      {/* Not the <li> itself: Motion has a drag of its own, and takes these handlers for that. */}
      <div
        className={styles.card}
        data-dragging={dragging || undefined}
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
          <StatusPicker value={issue.status} onChange={(status) => onChange({ status })} />
        </div>
        {/* The link's ::after covers the whole card. A link can be dragged by itself, which would drag its address. */}
        <Link to="/issues/$issueKey" params={{ issueKey: issue.key }} className={styles.title} draggable={false}>
          {issue.title}
        </Link>
        <Labels labels={issue.labels} />
        <div className={styles.cardFoot}>
          <PriorityPicker value={issue.priority} onChange={(priority) => onChange({ priority })} />
          {due && (
            <span className={styles.due} data-overdue={overdue || undefined}>
              {overdue ? `Overdue · ${due}` : due}
            </span>
          )}
          <span className={styles.assignee}>
            <AssigneePicker value={issue.assignee} onChange={(assignee) => onChange({ assignee })} />
          </span>
        </div>
      </div>
    </motion.li>
  )
}

/** Issues in a column per status, in workflow order. Dragging a card to another column changes its status. */
export function IssueBoard({
  issues,
  sort = 'priority',
  statuses = [],
  onCreate,
}: {
  issues: Issue[]
  /** The order within each column. */
  sort?: IssueSort
  /** The statuses to show a column for; none means all of them. */
  statuses?: string[]
  /** Called by a column's "+" button. */
  onCreate: (status: IssueStatus) => void
}) {
  // Up here, not in the cards: a card that changes column is a new one there, and would forget a failed change.
  const update = useUpdateListedIssue()
  const [draggedKey, setDraggedKey] = useState<string | null>(null)
  const [over, setOver] = useState<IssueStatus | null>(null)
  const dragged = issues.find((issue) => issue.key === draggedKey)

  function endDrag() {
    setDraggedKey(null)
    setOver(null)
  }

  /** Anything else that is dragged over the page, such as a file, is left to the browser. */
  function dropTarget(status: IssueStatus) {
    if (!dragged) return {}
    return {
      onDragOver: (event: DragEvent) => {
        event.preventDefault()
        event.dataTransfer.dropEffect = 'move'
        setOver(status)
      },
      onDragLeave: (event: DragEvent) => {
        // Moving onto a card inside the column also leaves the column's own element.
        if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setOver(null)
      },
      onDrop: (event: DragEvent) => {
        event.preventDefault()
        if (dragged.status !== status) update.mutate({ key: dragged.key, patch: { status } })
        endDrag()
      },
    }
  }

  const columns = ISSUE_STATUS_ORDER.filter((status) => statuses.length === 0 || statuses.includes(status))
  return (
    <div className={styles.wrap}>
      {update.isError && (
        <p role="alert" className={styles.problem}>
          {update.variables.key} could not be changed. Check your connection, then try again.
        </p>
      )}
      <div className={styles.board}>
        {columns.map((status) => {
          const label = ISSUE_STATUS_LABEL[status]
          const cards = sortIssues(issues.filter((issue) => issue.status === status), sort)
          return (
            <section
              key={status}
              className={styles.column}
              aria-labelledby={`column-${status}`}
              data-over={(over === status && dragged && dragged.status !== status) || undefined}
              {...dropTarget(status)}
            >
              <div className={styles.columnHead}>
                <StatusGlyph status={status} />
                <h2 id={`column-${status}`} className={styles.columnTitle}>
                  {label}
                </h2>
                <span className={styles.columnCount}>{cards.length}</span>
                <Tooltip content={`New issue in ${label}`}>
                  <button type="button" className={styles.columnAdd} aria-label={`New issue in ${label}`} onClick={() => onCreate(status)}>
                    <Icon icon={PlusSignIcon} size={16} />
                  </button>
                </Tooltip>
              </div>
              <motion.ul layoutScroll className={styles.cards}>
                <AnimatePresence initial={false} mode="popLayout">
                  {cards.map((issue) => (
                    <Card
                      key={issue.key}
                      issue={issue}
                      dragging={issue.key === draggedKey}
                      onChange={(patch) => update.mutate({ key: issue.key, patch })}
                      onDragStart={() => setDraggedKey(issue.key)}
                      onDragEnd={endDrag}
                    />
                  ))}
                </AnimatePresence>
              </motion.ul>
            </section>
          )
        })}
      </div>
    </div>
  )
}

/** Placeholder columns. */
export function IssueBoardLoading() {
  return (
    <div className={styles.wrap} aria-busy="true" aria-label="Loading issues">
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
