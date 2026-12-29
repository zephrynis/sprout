import { ArrowDown01Icon, PlusSignIcon } from '@hugeicons/core-free-icons'
import type { CSSProperties, ComponentProps, ComponentType, MouseEvent, ReactNode } from 'react'
import { Icon } from '@/components/ui/lib/icons'
import { Tooltip } from '@/components/ui/tooltip/tooltip'
import { useFolded } from '@/hooks/use-folded'
import { formatDeadline } from '@/lib/dates'
import type { ListedIssue } from '@/lib/types'
import styles from './issue-list.module.css'
import { ISSUE_GROUP_ORDER, StatusGlyph, type IssueSort, isOverdue, sortIssues } from './issue-meta'

/**
 * At most two labels on a row; the rest are summed up as "+N" with every name in its tooltip.
 * Narrower panels show only the first label (cut short if long) and count the others, so the stylesheet switches
 * between the wide "+N" and the compact one.
 */
function Labels({ labels }: { labels: ListedIssue['labels'] }) {
  if (labels.length === 0) return <span className={styles.labels} />
  const shown = labels.slice(0, 2)
  const rest = labels.length - shown.length
  const names = labels.map((label) => label.name).join(', ')
  return (
    <span className={styles.labels} data-field="labels" title={names}>
      {/* Read out whole whatever the width; the chips below are only the visible summary. */}
      <span className={styles.srOnly}>Labels: {names}</span>
      {shown.map((label, index) => (
        <span key={label.id} className={styles.label} data-extra={index > 0 || undefined} aria-hidden="true">
          {label.name}
        </span>
      ))}
      {rest > 0 && (
        <span className={styles.label} data-more="wide" aria-hidden="true">
          +{rest}
        </span>
      )}
      {labels.length > 1 && (
        <span className={styles.label} data-more="compact" aria-hidden="true">
          +{labels.length - 1}
        </span>
      )}
    </span>
  )
}

/** Phones: the first label and a count of the rest, on the line under the title. */
function SublineLabel({ labels }: { labels: ListedIssue['labels'] }) {
  const [first] = labels
  if (!first) return null
  return (
    <span className={styles.sublineLabels} title={labels.map((label) => label.name).join(', ')}>
      <span className={styles.sublineLabel}>{first.name}</span>
      {labels.length > 1 && <span className={styles.sublineMore}>+{labels.length - 1}</span>}
    </span>
  )
}

/** How a row is laid out. Whether its cells can be changed, and where it leads, is up to the list. */
export function IssueRowLayout({
  issue,
  check,
  priority,
  status,
  assignee,
  link,
  ...props
}: {
  issue: ListedIssue
  /** For selecting it, in the gutter. */
  check?: ReactNode
  priority: ReactNode
  status: ReactNode
  assignee: ReactNode
  /** The title, as a link with the class `issueTitle`. */
  link: ReactNode
} & ComponentProps<'li'>) {
  const overdue = isOverdue(issue)
  const due = issue.deadline ? formatDeadline(issue.deadline) : null

  return (
    <li {...props} className={styles.row} data-status={issue.status} data-overdue={overdue || undefined}>
      {check}
      <span className={styles.cellPriority}>
        {priority}
      </span>
      <span className={styles.key}>{issue.key}</span>
      <span className={styles.cellStatus}>
        {status}
      </span>
      <span className={styles.main}>
        {/* The link's ::after covers the whole row, so a click anywhere but the pickers opens the issue. */}
        {link}
        {/* Phones: the key and date move under the title. */}
        <span className={styles.subline} aria-hidden="true">
          <span className={styles.sublineKey}>{issue.key}</span>
          <SublineLabel labels={issue.labels} />
          {due && <span className={styles.sublineDue}>{overdue ? `Overdue · ${due}` : due}</span>}
        </span>
      </span>
      <Labels labels={issue.labels} />
      <span className={styles.due} data-field="deadline">
        {due && (
          <span title={overdue ? `Overdue, due ${due}` : `Due ${due}`}>
            {due}
          </span>
        )}
      </span>
      <span className={styles.cellAssignee}>
        {assignee}
      </span>
    </li>
  )
}

function Group<T extends ListedIssue>({
  issues,
  heading: Heading,
  Row,
  isFolded,
  onToggle,
  onCreate,
}: {
  /** At least one. They all have the same status. */
  issues: T[]
  heading: 'h2' | 'h3'
  Row: ComponentType<{ issue: T }>
  isFolded: boolean
  onToggle: () => void
  onCreate?: () => void
}) {
  const { status, statusId, statusName: label } = issues[0]

  function toggle(event: MouseEvent) {
    const group = event.currentTarget.closest('section')
    onToggle()
    // Its head stays in view while its rows scroll by, and would go with them.
    if (!isFolded) requestAnimationFrame(() => group?.scrollIntoView({ block: 'nearest' }))
  }

  return (
    <section className={styles.group} data-status={status} style={{ '--rows': isFolded ? 0 : issues.length } as CSSProperties} aria-labelledby={`group-${statusId}`}>
      <div className={styles.groupHead}>
        <Heading id={`group-${statusId}`} className={styles.groupTitle}>
          <button type="button" className={styles.groupToggle} aria-expanded={!isFolded} onClick={toggle}>
            <Icon icon={ArrowDown01Icon} size={14} className={styles.groupChevron} />
            <StatusGlyph status={status} />
            {label}
            <span className={styles.groupCount}>{issues.length}</span>
          </button>
        </Heading>
        {onCreate && (
          <Tooltip content={`New issue in ${label}`}>
            <button type="button" className={styles.groupAdd} aria-label={`New issue in ${label}`} onClick={onCreate}>
              <Icon icon={PlusSignIcon} size={16} />
            </button>
          </Tooltip>
        )}
      </div>
      {!isFolded && (
        <ul className={styles.rows}>
          {issues.map((issue) => (
            <Row key={issue.id ?? issue.key} issue={issue} />
          ))}
        </ul>
      )}
    </section>
  )
}

/** Issues by status: active work first, and in each group in the order asked for. */
export const groupIssues = <T extends ListedIssue>(issues: T[], sort: IssueSort) =>
  [...new Set(issues.map((issue) => issue.statusId))]
    .map((statusId) => sortIssues(issues.filter((issue) => issue.statusId === statusId), sort))
    .sort(([a], [b]) => ISSUE_GROUP_ORDER.indexOf(a.status) - ISSUE_GROUP_ORDER.indexOf(b.status) || a.statusPosition - b.statusPosition)

/** The statuses whose groups are folded. The same in every list. */
export const useFoldedGroups = () => useFolded('sprout.issues.folded')

/** Issues in status groups, to read. `IssueWorkList` is the one to work in. */
export function IssueList<T extends ListedIssue>({
  groups,
  heading = 'h2',
  Row,
  folded,
  onToggle,
  onCreate,
}: {
  groups: T[][]
  /** The ids of statuses, from `useFoldedGroups`. */
  folded: string[]
  onToggle: (statusId: string) => void
  /** Level of the group headings, to suit the page around the list. */
  heading?: 'h2' | 'h3'
  /** Draws one issue. */
  Row: ComponentType<{ issue: T }>
  /** Called by a group's "+" button, which is only there with this. */
  onCreate?: (statusId: string) => void
}) {
  return (
    <div className={styles.groups}>
      {groups.map((group) => (
        <Group
          key={group[0].statusId}
          issues={group}
          heading={heading}
          Row={Row}
          isFolded={folded.includes(group[0].statusId)}
          onToggle={() => onToggle(group[0].statusId)}
          onCreate={onCreate && (() => onCreate(group[0].statusId))}
        />
      ))}
    </div>
  )
}

/** Placeholder rows; `groups` is how many to draw in each group. */
export function IssueListLoading({ groups = [4, 3] }: { groups?: number[] }) {
  return (
    <div className={styles.groups} aria-busy="true" aria-label="Loading issues">
      {groups.map((rows, group) => (
        <div key={group} className={styles.group} aria-hidden="true">
          <div className={styles.groupHead}>
            <span className={styles.placeholderDot} />
            <span className={styles.placeholder} style={{ width: 88 }} />
          </div>
          <ul className={styles.rows}>
            {Array.from({ length: rows }, (_, index) => (
              <li key={index} className={`${styles.row} ${styles.rowPlaceholder}`}>
                <span className={styles.cellPriority}>
                  <span className={styles.placeholderDot} />
                </span>
                <span className={styles.key}>
                  <span className={styles.placeholder} style={{ width: 44 }} />
                </span>
                <span className={styles.cellStatus}>
                  <span className={styles.placeholderDot} />
                </span>
                {/* Varying widths read as titles rather than one solid block. */}
                <span className={styles.main}>
                  <span className={styles.placeholder} style={{ width: `${38 + ((index * 23 + group * 11) % 34)}%` }} />
                </span>
                <span className={styles.labels} />
                <span className={styles.due} />
                <span className={styles.cellAssignee}>
                  <span className={styles.placeholderAvatar} />
                </span>
              </li>
            ))}
          </ul>
        </div>
      ))}
    </div>
  )
}
