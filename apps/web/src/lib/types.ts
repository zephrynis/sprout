/** Types shared by the issue, inbox and project screens. The API client converts responses into these shapes. */

export type NotificationType = 'assignment' | 'comment' | 'status'

export const NOTIFICATION_TYPES: { value: NotificationType; label: string }[] = [
  { value: 'assignment', label: 'Assignments' },
  { value: 'comment', label: 'Comments' },
  { value: 'status', label: 'Status changes' },
]

/** A person, label or project: something referred to by id and shown by name. */
export interface Named {
  id: string
  name: string
}

/** A file attached to a comment. Only its details are kept; nothing is uploaded yet. */
export interface Attachment {
  name: string
  /** Size in bytes. */
  size: number
}

export type IssueStatus = 'backlog' | 'todo' | 'in_progress' | 'done'
export type IssuePriority = 'none' | 'urgent' | 'high' | 'medium' | 'low'

/** A pointer to another issue, with just enough to show it in a list. */
export interface IssueRef {
  key: string
  title: string
  status: IssueStatus
}

/** A pointer to a pull request, with just enough to show it in a list. */
export interface PullRequestRef {
  repo: string
  number: number
  title: string
  state: PullRequestState
}

export interface Issue {
  key: string
  title: string
  description: string
  status: IssueStatus
  priority: IssuePriority
  assignee: Named | null
  /** Id of the team that owns the issue. */
  teamId: string
  /** Due date as `YYYY-MM-DD`, or null when none is set. */
  deadline: string | null
  /** The project this issue belongs to, if any. */
  project: Named | null
  labels: Named[]
  linkedPullRequests: PullRequestRef[]
  /** Issues that must be finished before this one can be. */
  blockedBy: IssueRef[]
  /** Issues that are waiting on this one. */
  blocking: IssueRef[]
  related: IssueRef[]
  /** Timeline of events, oldest first. */
  activity: ActivityEvent[]
}

export type PullRequestState = 'draft' | 'open' | 'merged' | 'closed'
export type ActivityType = 'created' | 'assigned' | 'status_changed' | 'labeled' | 'commented'

/** A reply in the thread under a comment. */
export interface Reply {
  id: string
  actor: string
  body: string
  time: string
  attachments?: Attachment[]
}

/** One entry in an issue's timeline. */
export interface ActivityEvent {
  id: string
  type: ActivityType
  actor: string
  time: string
  /** What the event points at: the person assigned, or the new status or label. */
  target?: string
  /** Text written by the actor, for comments. */
  body?: string
  attachments?: Attachment[]
  /** Replies to this event's text, oldest first. */
  replies?: Reply[]
}

export function initials(name: string) {
  return name
    .split(' ')
    .map((part) => part[0])
    .slice(0, 2)
    .join('')
    .toUpperCase()
}
