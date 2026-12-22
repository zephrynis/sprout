/**
 * Types shared by the issue and pull request views, plus sample pull request
 * notifications. Issues and their notifications come from the API; pull
 * requests are not connected to a git host yet, so the inbox shows samples.
 */

export type NotificationType = 'assignment' | 'comment' | 'status' | 'review'

export const NOTIFICATION_TYPES: { value: NotificationType; label: string }[] = [
  { value: 'assignment', label: 'Assignments' },
  { value: 'comment', label: 'Comments' },
  { value: 'status', label: 'Status changes' },
  { value: 'review', label: 'Review requests' },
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
  kind: 'issue'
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
export type ChecksState = 'passing' | 'failing' | 'pending'
/** One CI job that ran against the pull request. */
export interface CheckRun {
  name: string
  state: ChecksState
  /** How long it took, or how long it has been running. */
  duration: string
}

export type ReviewState = 'approved' | 'changes_requested' | 'pending'

export type ActivityType =
  // Issues
  | 'created'
  | 'assigned'
  | 'status_changed'
  | 'labeled'
  | 'pull_request_linked'
  // Pull requests
  | 'opened'
  | 'review_requested'
  | 'pushed'
  | 'commented'
  | 'approved'
  | 'changes_requested'
  | 'auto_merge_enabled'
  | 'merged'
  | 'closed'

/** A reply in the thread under a comment. */
export interface Reply {
  id: string
  actor: string
  body: string
  time: string
  attachments?: Attachment[]
}

/** One entry in an issue's or pull request's timeline. */
export interface ActivityEvent {
  id: string
  type: ActivityType
  actor: string
  time: string
  /**
   * What the event points at: the person assigned or asked to review, the new status or label,
   * the linked pull request, the commits pushed, the branch merged into, or the file commented on.
   */
  target?: string
  /** Text written by the actor, for comments and reviews. */
  body?: string
  attachments?: Attachment[]
  /** Replies to this event's text, oldest first. */
  replies?: Reply[]
}

/** One step of a pull request's guide: a part of the change, in suggested reading order. */
export interface GuideStep {
  title: string
  body: string
  /** Paths of the files this step covers. */
  files: string[]
}

export interface DiffLine {
  type: 'add' | 'remove' | 'context'
  text: string
}

export type FileCategory = 'implementation' | 'tests' | 'documentation' | 'configuration'

/** Display order and names for the groups of changed files. */
export const FILE_CATEGORIES: { value: FileCategory; label: string }[] = [
  { value: 'implementation', label: 'Implementation' },
  { value: 'tests', label: 'Tests' },
  { value: 'documentation', label: 'Documentation' },
  { value: 'configuration', label: 'Configuration' },
]

export interface DiffFile {
  path: string
  category: FileCategory
  additions: number
  deletions: number
  lines: DiffLine[]
  /** Whether the current user has ticked this file off as reviewed. */
  reviewed?: boolean
}

/** Labels that can be applied to a pull request. */
export const PULL_REQUEST_LABELS = ['Bug', 'Feature', 'Refactor', 'Dependencies', 'Needs tests']

export interface PullRequest {
  kind: 'pull_request'
  repo: string
  number: number
  /** Web address of the pull request on the git host. */
  url: string
  /** The issue this pull request resolves, if it is linked to one. */
  linkedIssue: { key: string; title: string } | null
  labels: string[]
  title: string
  description: string
  state: PullRequestState
  author: string
  sourceBranch: string
  targetBranch: string
  additions: number
  deletions: number
  /** Overall result across `checkRuns`. */
  checks: ChecksState
  checkRuns: CheckRun[]
  reviewers: { name: string; state: ReviewState }[]
  /** Timeline of events, oldest first. */
  activity: ActivityEvent[]
  guide: GuideStep[]
  /** Every changed file, with its diff. */
  files: DiffFile[]
}

/** A sample inbox entry about a pull request. */
export interface SamplePullRequestNotification {
  id: string
  type: NotificationType
  /** Who triggered the notification. */
  actor: string
  /** What they did, phrased to follow the actor's name. */
  action: string
  pullRequest: PullRequest
  time: string
  unread: boolean
}

export function initials(name: string) {
  return name
    .split(' ')
    .map((part) => part[0])
    .slice(0, 2)
    .join('')
    .toUpperCase()
}
