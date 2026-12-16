import {
  IconCircleCheckFilled,
  IconCircleDashed,
  IconCircleFilled,
  IconGitMerge,
  IconGitPullRequest,
  IconGitPullRequestClosed,
  IconGitPullRequestDraft,
  IconProgress,
  type Icon,
} from '@tabler/icons-react'
import type { IssueStatus, NotificationSubject, PullRequestState } from '@/lib/inbox-data'
import { cn } from '@/lib/utils'

export interface StateMeta {
  label: string
  icon: Icon
  /** Text colour class for the icon. */
  className: string
}

export const ISSUE_STATUS: Record<IssueStatus, StateMeta> = {
  backlog: { label: 'Backlog', icon: IconCircleDashed, className: 'text-muted-foreground' },
  todo: { label: 'Todo', icon: IconCircleFilled, className: 'text-muted-foreground' },
  in_progress: { label: 'In progress', icon: IconProgress, className: 'text-amber-400' },
  done: { label: 'Done', icon: IconCircleCheckFilled, className: 'text-emerald-400' },
}

export const PULL_REQUEST_STATE: Record<PullRequestState, StateMeta> = {
  draft: { label: 'Draft', icon: IconGitPullRequestDraft, className: 'text-muted-foreground' },
  open: { label: 'Open', icon: IconGitPullRequest, className: 'text-emerald-400' },
  merged: { label: 'Merged', icon: IconGitMerge, className: 'text-violet-400' },
  closed: { label: 'Closed', icon: IconGitPullRequestClosed, className: 'text-red-400' },
}

export function subjectState(subject: NotificationSubject): StateMeta {
  return subject.kind === 'issue'
    ? ISSUE_STATUS[subject.status]
    : PULL_REQUEST_STATE[subject.state]
}

/** Icon for an issue's status or a pull request's state; the name is in its tooltip. */
export function SubjectState({
  subject,
  className,
}: {
  subject: NotificationSubject
  className?: string
}) {
  const state = subjectState(subject)
  return (
    <state.icon
      role="img"
      aria-label={state.label}
      title={state.label}
      className={cn('size-3.5 shrink-0', state.className, className)}
    />
  )
}
