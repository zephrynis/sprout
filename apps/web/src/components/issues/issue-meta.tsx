import type { IssuePriority } from '@/lib/inbox-data'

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
