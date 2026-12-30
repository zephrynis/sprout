/** Types shared by the issue, inbox and project screens. The API client converts responses into these shapes. */

/** A person, label or project: something referred to by id and shown by name. */
export interface Named {
  id: string
  name: string
}

/** A file attached to a comment. */
export interface Attachment {
  name: string
  /** Size in bytes. */
  size: number
  /** Missing where only the name and size are shown: on public pages, and for those from before files were kept. */
  url?: string | null
}

/** The category of a status. A workspace has at least one status of its own in each. */
export type IssueStatus = 'backlog' | 'todo' | 'in_progress' | 'done'

/** One of the workspace's own statuses. */
export interface WorkspaceStatus extends Named {
  category: IssueStatus
  /** Its place within the category. */
  position: number
}
export type IssuePriority = 'none' | 'urgent' | 'high' | 'medium' | 'low'

/** A pointer to another issue, with just enough to show it in a list. */
export interface IssueRef {
  /** Left out where only the key is known, and on public pages. */
  id?: string
  key: string
  title: string
  status: IssueStatus
}

/** What another issue is to one: it has to be finished first, waits for this one, or is only related. */
export type RelationType = 'blocked_by' | 'blocking' | 'related'

/** A sub-issue, as its parent lists it. */
export interface SubIssue extends IssueRef {
  statusName: string
  priority: IssuePriority
  assignee: Named | null
}

/** A pointer to a pull request, with just enough to show it in a list. */
export interface PullRequestRef {
  id: string
  repository: string
  number: number
  title: string
  state: PullRequestState
  checksState: 'none' | 'pending' | 'passing' | 'failing' | 'unknown'
  /** Its page at the code host. Only there once the issue itself has been read. */
  url?: string
}

export interface Issue {
  id: string
  key: string
  title: string
  description: string
  status: IssueStatus
  statusId: string
  statusName: string
  statusPosition: number
  priority: IssuePriority
  assignee: Named | null
  /** Id of the team that owns the issue. */
  teamId: string
  /** Due date as `YYYY-MM-DD`, or null when none is set. */
  deadline: string | null
  /** The project this issue belongs to, if any. */
  project: Named | null
  labels: Named[]
  /** ISO times. A comment counts as an update. */
  createdAt: string
  updatedAt: string
  /** Set on a sub-issue: the issue it is part of. */
  parent: IssueRef | null
  /** How many sub-issues it has, and how many of those are done. */
  subIssueCount: number
  subIssueDoneCount: number
  /** Oldest first. Empty in lists, which only have the counts. */
  subIssues: SubIssue[]
  linkedPullRequests: PullRequestRef[]
  /** Issues that must be finished before this one can be. Like the next two, empty in lists. */
  blockedBy: IssueRef[]
  /** Issues that are waiting on this one. */
  blocking: IssueRef[]
  related: IssueRef[]
  /** Timeline of events, oldest first. */
  activity: ActivityEvent[]
}

/** Someone who is only shown. Public pages are not told the id. */
export type Person = Pick<Named, 'name'> & Partial<Named>

/** What a list draws of an issue. */
export type ListedIssue = Pick<
  Issue,
  | 'key'
  | 'title'
  | 'status'
  | 'statusId'
  | 'statusName'
  | 'statusPosition'
  | 'priority'
  | 'deadline'
  | 'labels'
  | 'createdAt'
  | 'updatedAt'
> & {
  /** Left out on public pages. */
  id?: string
  assignee: Person | null
}

export type PullRequestState = 'draft' | 'open' | 'merged' | 'closed'

export type ActivityType =
  | 'created'
  | 'assigned'
  | 'status_changed'
  | 'labeled'
  | 'commented'
  | 'parent_set'
  | 'parent_removed'
  | 'mentioned'
  | `${RelationType}_${'added' | 'removed'}`

/** A reply in the thread under a comment. */
export interface Reply {
  id: string
  actor: string
  /** Whether an agent wrote it for someone, whom `actor` names too. */
  isAgent: boolean
  /** The agent's run. Left out on public pages. */
  agentRunId?: string
  body: string
  time: string
  attachments?: Attachment[]
}

/** One entry in an issue's timeline. */
export interface ActivityEvent {
  id: string
  /** Shown before it is saved, with an id that is not the real one. */
  isUnsaved?: boolean
  type: ActivityType
  actor: string
  /** Whether an agent did it for someone, whom `actor` names too. */
  isAgent: boolean
  /** The agent's run. Left out on public pages. */
  agentRunId?: string
  time: string
  /** Set if merging this pull request did it. Left out on public pages. */
  mergedPullRequest?: { id: string; number: number }
  /** What the event points at: the person assigned, the new status or label, the key of the parent issue or of a related one, or who is mentioned. */
  target?: string
  /** Text written by the actor, for comments. */
  body?: string
  attachments?: Attachment[]
  /** Replies to this event's text, oldest first. */
  replies?: Reply[]
}
