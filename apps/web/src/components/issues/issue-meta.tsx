import { todayISO } from '@/lib/dates'
import type { ActivityType, IssuePriority, IssueStatus, ListedIssue, RelationType, WorkspaceStatus } from '@/lib/types'
import styles from './issue-meta.module.css'

/**
 * How issue priorities and the categories of statuses read: a label and a small 16px glyph. Colour comes from the glyph's `data-*`
 * attribute in issue-meta.module.css, so every place that shows one stays in step.
 */
export const ISSUE_STATUS_LABEL: Record<IssueStatus, string> = {
  backlog: 'Backlog',
  todo: 'Todo',
  in_progress: 'In progress',
  done: 'Done',
}

export const PRIORITY_LABEL: Record<IssuePriority, string> = {
  none: 'No priority',
  urgent: 'Urgent',
  high: 'High',
  medium: 'Medium',
  low: 'Low',
}

/** Workflow order, for menus. */
export const ISSUE_STATUS_ORDER: IssueStatus[] = ['backlog', 'todo', 'in_progress', 'done']
/** Order of groups in the list: active work first, finished work last. */
export const ISSUE_GROUP_ORDER: IssueStatus[] = ['in_progress', 'todo', 'backlog', 'done']
/** Menu order: no priority first, then most to least urgent. */
export const PRIORITY_ORDER: IssuePriority[] = ['none', 'urgent', 'high', 'medium', 'low']

/** The category of the status an issue was once moved to. Unknown if that has since been renamed or deleted. */
export const categoryOf = (name: string | null | undefined, statuses: WorkspaceStatus[]) =>
  statuses.find((status) => status.name === name)?.category ?? ISSUE_STATUS_ORDER.find((category) => ISSUE_STATUS_LABEL[category] === name)

/** What an issue is to another, as in "ENG-1 is blocked by ENG-2". */
export const RELATION_WORDS: Record<RelationType, string> = { blocked_by: 'blocked by', blocking: 'blocking', related: 'related to' }

/** What someone did when they added or removed a relation, for an issue's history. */
export function describeRelation(event: Extract<ActivityType, `${RelationType}_${string}`>, target = 'another issue') {
  const [, type, what] = /^(.+)_(added|removed)$/.exec(event)!
  return `marked it as ${what === 'removed' ? 'no longer ' : ''}${RELATION_WORDS[type as RelationType]} ${target}`
}

const glyphClass = (className?: string) => [styles.glyph, className].filter(Boolean).join(' ')

/** Status as a ring: dashed for backlog, open for todo, half full in progress, filled with a tick when done. */
export function StatusGlyph({ status, className }: { status: IssueStatus; className?: string }) {
  return (
    <svg
      viewBox="0 0 16 16"
      width="16"
      height="16"
      aria-hidden="true"
      className={glyphClass(className)}
      data-issue-status={status}
      fill="none"
    >
      {status === 'backlog' && (
        <circle cx="8" cy="8" r="6" stroke="currentColor" strokeWidth="1.5" strokeDasharray="2.1 2.1" />
      )}
      {status === 'todo' && <circle cx="8" cy="8" r="6" stroke="currentColor" strokeWidth="1.5" />}
      {status === 'in_progress' && (
        <>
          <circle cx="8" cy="8" r="6" stroke="currentColor" strokeWidth="1.5" />
          <path d="M8 4.5a3.5 3.5 0 0 1 0 7z" fill="currentColor" />
        </>
      )}
      {status === 'done' && (
        <>
          <circle cx="8" cy="8" r="6.75" fill="currentColor" />
          <path
            d="M5.4 8.2 7.2 10l3.4-3.6"
            stroke="var(--surface-raised)"
            strokeWidth="1.6"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </>
      )}
    </svg>
  )
}

const BAR_LEVEL: Record<IssuePriority, number> = { none: 0, low: 1, medium: 2, high: 3, urgent: 3 }

/** Priority as signal bars; urgent is a small filled square with an exclamation mark; none is three dashes. */
export function PriorityGlyph({ priority, className }: { priority: IssuePriority; className?: string }) {
  return (
    <svg
      viewBox="0 0 16 16"
      width="16"
      height="16"
      aria-hidden="true"
      className={glyphClass(className)}
      data-issue-priority={priority}
    >
      {priority === 'urgent' ? (
        <>
          <rect x="1.75" y="1.75" width="12.5" height="12.5" rx="3" fill="currentColor" />
          <rect x="7.2" y="4.2" width="1.6" height="5" rx=".8" fill="var(--surface-raised)" />
          <rect x="7.2" y="10.4" width="1.6" height="1.6" rx=".8" fill="var(--surface-raised)" />
        </>
      ) : priority === 'none' ? (
        [2, 6.5, 11].map((x) => <rect key={x} x={x} y="7.25" width="3" height="1.5" rx=".75" fill="currentColor" opacity=".7" />)
      ) : (
        [6, 9, 12].map((height, index) => (
          <rect
            key={height}
            x={2 + index * 4.5}
            y={13.5 - height}
            width="3"
            height={height}
            rx="1"
            fill="currentColor"
            opacity={index < BAR_LEVEL[priority] ? 1 : 0.28}
          />
        ))
      )}
    </svg>
  )
}

/** An open issue whose deadline has passed. */
export function isOverdue(issue: { deadline: string | null; status: IssueStatus }) {
  return issue.deadline !== null && issue.status !== 'done' && issue.deadline < todayISO()
}

const PRIORITY_RANK: Record<IssuePriority, number> = { urgent: 0, high: 1, medium: 2, low: 3, none: 4 }

/** Most urgent first; ties broken by newest issue number. */
export function compareIssues(
  a: { priority: IssuePriority; key: string },
  b: { priority: IssuePriority; key: string },
) {
  return (
    PRIORITY_RANK[a.priority] - PRIORITY_RANK[b.priority] ||
    Number(b.key.split('-')[1]) - Number(a.key.split('-')[1])
  )
}

/** The orders a list can be put in, in menu order. */
export const ISSUE_SORTS = ['priority', 'deadline', 'updated', 'created'] as const
export type IssueSort = (typeof ISSUE_SORTS)[number]
export const ISSUE_SORT_LABEL: Record<IssueSort, string> = {
  priority: 'Priority',
  deadline: 'Deadline',
  updated: 'Updated',
  created: 'Created',
}

const newestFirst = (a: string, b: string) => Date.parse(b) - Date.parse(a)

/** Most urgent, soonest due, or most recent first. Issues without a deadline come last; ties go by priority. */
export function sortIssues<T extends ListedIssue>(issues: T[], sort: IssueSort) {
  return [...issues].sort((a, b) => {
    let order = 0
    if (sort === 'deadline' && a.deadline !== b.deadline) {
      order = a.deadline === null ? 1 : b.deadline === null ? -1 : a.deadline < b.deadline ? -1 : 1
    } else if (sort === 'updated') order = newestFirst(a.updatedAt, b.updatedAt)
    else if (sort === 'created') order = newestFirst(a.createdAt, b.createdAt)
    return order || compareIssues(a, b)
  })
}

/** How many issues there are for each key, e.g. each status; an issue can count towards several, e.g. its labels. */
export function countBy(issues: ListedIssue[], keyOf: (issue: ListedIssue) => string[]) {
  const counts: Record<string, number> = {}
  for (const issue of issues) for (const key of keyOf(issue)) counts[key] = (counts[key] ?? 0) + 1
  return counts
}
