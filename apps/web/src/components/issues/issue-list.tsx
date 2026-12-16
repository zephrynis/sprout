import { IconPlus } from '@tabler/icons-react'
import { Link } from '@tanstack/react-router'
import { ISSUE_STATUS } from '@/components/inbox/subject-state'
import { Button } from '@/components/ui/button'
import { Skeleton } from '@/components/ui/skeleton'
import type { IssuePatch } from '@/lib/api/client'
import { useUpdateListedIssue } from '@/lib/api/queries'
import type { Issue, IssueStatus } from '@/lib/inbox-data'
import { formatDeadline } from '@/lib/reference-data'
import { cn } from '@/lib/utils'
import { STATUS_GROUP_ORDER, compareIssues } from './issue-meta'
import { AssigneePicker, PriorityPicker, StatusPicker } from './property-pickers'

function IssueRow({ issue }: { issue: Issue }) {
  const update = useUpdateListedIssue()
  const change = (patch: IssuePatch) => update.mutate({ key: issue.key, patch })
  return (
    <li className="relative flex h-10 items-center gap-1.5 border-b border-border/60 px-3 text-sm hover:bg-accent/40">
      <PriorityPicker variant="icon" value={issue.priority} onChange={(priority) => change({ priority })} />
      <span className="w-16 shrink-0 text-muted-foreground tabular-nums max-sm:hidden">
        {issue.key}
      </span>
      <StatusPicker variant="icon" value={issue.status} onChange={(status) => change({ status })} />
      {/* The link's ::after covers the whole row, so clicking anywhere else on it opens the issue. */}
      <Link
        to="/issues/$issueKey"
        params={{ issueKey: issue.key }}
        className="ml-1 min-w-0 flex-1 truncate font-medium outline-none after:absolute after:inset-0 focus-visible:underline"
      >
        {issue.title}
      </Link>
      <div className="flex shrink-0 items-center gap-1.5 max-lg:hidden">
        {issue.labels.map((label) => (
          <span
            key={label.id}
            className="inline-flex h-5 items-center rounded-full border px-2 text-xs text-muted-foreground"
          >
            {label.name}
          </span>
        ))}
      </div>
      {issue.deadline && (
        <span className="shrink-0 text-xs text-muted-foreground max-md:hidden">
          {formatDeadline(issue.deadline)}
        </span>
      )}
      <AssigneePicker variant="icon" value={issue.assignee} onChange={(assignee) => change({ assignee })} />
    </li>
  )
}

/** Issues grouped by status, each row linking to the issue. */
export function IssueList({
  issues,
  onCreate,
}: {
  issues: Issue[]
  /** Called with the group's status when its "+" button is pressed. */
  onCreate: (status: IssueStatus) => void
}) {
  return (
    <div className="flex-1 overflow-y-auto">
      {STATUS_GROUP_ORDER.map((status) => {
        const group = issues.filter((issue) => issue.status === status).sort(compareIssues)
        if (group.length === 0) return null
        const meta = ISSUE_STATUS[status]
        return (
          <section key={status} aria-label={meta.label}>
            <div className="sticky top-0 z-10 flex h-9 items-center gap-2 border-b bg-muted px-4 text-sm">
              <meta.icon aria-hidden="true" className={cn('size-4 shrink-0', meta.className)} />
              <h2 className="font-medium">{meta.label}</h2>
              <span className="text-muted-foreground tabular-nums">{group.length}</span>
              <Button
                variant="ghost"
                size="icon-xs"
                aria-label={`New issue in ${meta.label}`}
                onClick={() => onCreate(status)}
                className="ml-auto text-muted-foreground"
              >
                <IconPlus />
              </Button>
            </div>
            <ul>
              {group.map((issue) => (
                <IssueRow key={issue.key} issue={issue} />
              ))}
            </ul>
          </section>
        )
      })}
    </div>
  )
}

/** Placeholder rows shown while an issue list loads. */
export function IssueListSkeleton() {
  return (
    <div aria-busy="true" aria-label="Loading issues" className="flex-1 overflow-hidden">
      <div className="flex h-9 items-center border-b bg-muted px-4">
        <Skeleton className="h-3.5 w-28 bg-foreground/10" />
      </div>
      {Array.from({ length: 6 }, (_, index) => (
        <div key={index} className="flex h-10 items-center gap-2.5 border-b border-border/60 px-4">
          <Skeleton className="size-4" />
          <Skeleton className="h-3.5 w-14 max-sm:hidden" />
          <Skeleton className="size-4 rounded-full" />
          {/* Varying widths read as text rather than a solid block. */}
          <Skeleton className="h-3.5" style={{ width: `${30 + ((index * 17) % 35)}%` }} />
          <Skeleton className="ml-auto size-5 rounded-full" />
        </div>
      ))}
    </div>
  )
}
