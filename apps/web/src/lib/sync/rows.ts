/** What `docs/sync.md` says about the rows and the answers they come in. */
import type { AgentNotification, ProjectStatus, PullRequestEvent, WorkspaceRole } from '@/lib/api/client'
import type { ChecksState, HostUser, ReviewState } from '@/lib/api/pull-requests'
import type { Theme } from '@/lib/theme'
import type { IssuePriority, IssueStatus, Named, PullRequestState, WorkspaceStatus } from '@/lib/types'

/** The shape of the rows that this page was made for. Goes up together with the API's. */
export const SCHEMA = 4

export type NotificationRow = { id: string; read: boolean; createdAt: string } & (
  | {
      type: 'assignment' | 'mention' | 'comment' | 'status'
      issueId: string
      eventId: string
      actor: Named | null
      agentRunId: string | null
      isReply: boolean
      target: string | null
      excerpt: string | null
    }
  | { type: 'pull_request'; event: PullRequestEvent; actor: { id: null; name: string } | null; pullRequestId: string }
  | {
      type: 'agent'
      event: AgentNotification['event']
      issueId: string | null
      run: Omit<AgentNotification['run'], 'repository' | 'pullRequest'> & {
        repositoryIds: string[]
        pulls: { repositoryId: string; number: number }[]
      }
    }
)

export interface Rows {
  team: {
    id: string
    name: string
    key: string
    icon: string
    color: string
    closeOnMerge: boolean
    isPrivate: boolean
    nextIssueNumber: number
    joined: boolean
    memberIds: string[]
    createdAt: string
  }
  status: WorkspaceStatus
  label: Named
  member: {
    id: string
    name: string
    email: string | null
    username: string
    jobTitle: string | null
    avatarUrl: string | null
    role: WorkspaceRole
    joinedAt: string
  }
  project: {
    id: string
    name: string
    description: string
    status: ProjectStatus
    targetDate: string | null
    publicSince: string | null
    createdAt: string
    lead: Named | null
    teamIds: string[]
  }
  issue: {
    id: string
    key: string
    teamId: string
    title: string
    /** The category of its status. */
    status: IssueStatus
    statusId: string
    priority: IssuePriority
    assigneeId: string | null
    projectId: string | null
    parentId: string | null
    deadline: string | null
    labelIds: string[]
    blockedByIds: string[]
    blockingIds: string[]
    relatedIds: string[]
    createdAt: string
    updatedAt: string
  }
  repository: {
    id: string
    name: string
    url: string | null
    private: boolean
    defaultBranch: string | null
    connectionId: string
    integration: { id: string; name: string; provider: string }
    /** Whether its pull requests have been read for the first time. */
    isRead: boolean
    error: string | null
  }
  pull: {
    id: string
    repositoryId: string
    number: number
    title: string
    url: string | null
    state: PullRequestState
    author: HostUser | null
    reviewers: (HostUser & { state: 'pending' | 'approved' | 'changes_requested' | 'commented' })[]
    additions: number | null
    deletions: number | null
    coreAdditions: number | null
    coreDeletions: number | null
    reviewState: ReviewState
    checksState: ChecksState
    autoMerge: boolean
    labels: string[]
    openedAt: string
    updatedAt: string
    issueIds: string[]
  }
  notification: NotificationRow
  /** Only one's own, with one's own id. */
  preferences: { id: string; theme: Theme | null; importedTheme: Theme | null }
}

export type Entity = keyof Rows
export type AnyRow = Rows[Entity]

export const ENTITIES = ['team', 'status', 'label', 'member', 'project', 'issue', 'repository', 'pull', 'notification', 'preferences'] as const satisfies Entity[]

export type AllRows = { [E in Entity]: Rows[E][] }

/** Makes something for each entity. */
export const forEntities = <T>(make: (entity: Entity) => T) =>
  Object.fromEntries(ENTITIES.map((entity) => [entity, make(entity)])) as Record<Entity, T>

/** Where in a workspace's history something is. Versions of two epochs say nothing about each other. */
export interface Position {
  version: number
  epoch: string
}

export interface Everything extends Position {
  schema: number
  rows: AllRows
}

export interface Changes {
  from: number
  to: number
  rows?: Partial<AllRows>
  deleted?: Partial<Record<Entity, string[]>>
  touched?: { run?: string[] }
}

export interface Reset {
  reset: true
  schema: number
}
