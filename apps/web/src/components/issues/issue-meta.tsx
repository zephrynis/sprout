import {
  IconAlertSquareFilled,
  IconAntennaBars3,
  IconAntennaBars4,
  IconAntennaBars5,
  IconLineDashed,
  type Icon,
} from '@tabler/icons-react'
import type { IssuePriority, IssueStatus } from '@/lib/inbox-data'
import { cn } from '@/lib/utils'

export const PRIORITY: Record<IssuePriority, { label: string; icon: Icon; className: string }> = {
  none: { label: 'No priority', icon: IconLineDashed, className: 'text-muted-foreground' },
  urgent: { label: 'Urgent', icon: IconAlertSquareFilled, className: 'text-orange-400' },
  high: { label: 'High', icon: IconAntennaBars5, className: 'text-muted-foreground' },
  medium: { label: 'Medium', icon: IconAntennaBars4, className: 'text-muted-foreground' },
  low: { label: 'Low', icon: IconAntennaBars3, className: 'text-muted-foreground' },
}

/** Menu order: no priority first, then most to least urgent. */
export const PRIORITY_ORDER: IssuePriority[] = ['none', 'urgent', 'high', 'medium', 'low']

/** Workflow order, used for menus. */
export const STATUS_ORDER: IssueStatus[] = ['backlog', 'todo', 'in_progress', 'done']

/** Order of groups in an issue list: active work first, finished work last. */
export const STATUS_GROUP_ORDER: IssueStatus[] = ['in_progress', 'todo', 'backlog', 'done']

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

export function PriorityIcon({
  priority,
  className,
}: {
  priority: IssuePriority
  className?: string
}) {
  const meta = PRIORITY[priority]
  return (
    <meta.icon
      role="img"
      aria-label={`Priority: ${meta.label}`}
      title={meta.label}
      className={cn('size-4 shrink-0', meta.className, className)}
    />
  )
}
