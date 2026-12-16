/**
 * The only place the app talks to the backend. Each function calls one endpoint
 * and converts the response into the shapes the UI components use.
 */
import type {
  ActivityEvent,
  ActivityType,
  Attachment,
  Issue,
  IssuePriority,
  IssueStatus,
  Named,
} from '@/lib/inbox-data'

export type { Named }

// ---------------------------------------------------------------------------
// Requests and errors

/** A response from the API that was not a success. `message` is safe to show to the user. */
export class ApiError extends Error {
  readonly status: number
  readonly code: string

  constructor(status: number, code: string, message: string) {
    super(message)
    this.status = status
    this.code = code
  }
}

export class NotFoundError extends ApiError {}

/** The session is missing or has expired. */
export class UnauthorizedError extends ApiError {}

async function request<T>(method: string, path: string, body?: unknown): Promise<T> {
  const response = await fetch(`/api${path}`, {
    method,
    headers: body === undefined ? undefined : { 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  })

  if (response.ok) {
    return response.status === 204 ? (undefined as T) : ((await response.json()) as T)
  }

  // Errors normally arrive as `{ error: { code, message } }`; a proxy or crash may send something else.
  const payload: { error?: { code?: string; message?: string } } | null = await response
    .json()
    .catch(() => null)
  const code = payload?.error?.code ?? 'unknown'
  const message = payload?.error?.message ?? 'The request failed.'
  if (response.status === 401) throw new UnauthorizedError(401, code, message)
  if (response.status === 404) throw new NotFoundError(404, code, message)
  throw new ApiError(response.status, code, message)
}

const segment = encodeURIComponent

// ---------------------------------------------------------------------------
// Shapes

export type WorkspaceRole = 'owner' | 'member'

export interface Session {
  user: { id: string; name: string; email: string }
  workspace: { id: string; name: string; slug: string }
  /** The user's role in `workspace`. */
  role: WorkspaceRole
}

export interface WorkspaceSummary {
  id: string
  name: string
  slug: string
  role: WorkspaceRole
}

export interface Member extends Named {
  email: string
  role: WorkspaceRole
}

export interface Invite {
  id: string
  createdAt: string
  expiresAt: string
  /** Name of who created it, or null if their account is gone. */
  createdBy: string | null
}

/** A newly created invite. `token` goes in the link and cannot be retrieved again. */
export interface CreatedInvite extends Invite {
  token: string
}

export type TeamIconName =
  | 'terminal'
  | 'palette'
  | 'flame'
  | 'lifebuoy'
  | 'coin'
  | 'settings'
  | 'flag'

export interface Team {
  id: string
  name: string
  /**
   * The team's ID, chosen by its creator: 2 to 10 upper-case letters and digits.
   * It prefixes issue keys (`ENG` in `ENG-142`) and appears in the team's URLs.
   */
  key: string
  icon: TeamIconName
  /** Any CSS colour. */
  color: string
  /** Whether the signed-in user is a member. */
  joined: boolean
}

/** What the create-issue dialog collects. */
export interface IssueDraft {
  teamId: string
  title: string
  description?: string
  status?: IssueStatus
  priority?: IssuePriority
  assignee?: Named | null
  labels?: Named[]
}

/** Fields of an issue the UI can change. */
export type IssuePatch = Partial<
  Pick<
    Issue,
    'title' | 'description' | 'status' | 'priority' | 'assignee' | 'deadline' | 'project' | 'labels'
  >
>

export interface CommentBody {
  body: string
  attachments: Attachment[]
  /** Set to reply to a comment instead of adding a new one. */
  parentId?: string
}

/** One entry in the inbox about an issue. */
export interface IssueNotification {
  id: string
  type: 'assignment' | 'comment' | 'status'
  read: boolean
  /** Short relative time, e.g. "12m". */
  time: string
  /** Name of who caused it. */
  actor: string
  /** For comments: whether it was a reply to a comment. */
  isReply: boolean
  /** For status changes: the new status's name. */
  target: string | null
  issue: { key: string; title: string; status: IssueStatus }
}

interface WireReply {
  id: string
  actor: Named | null
  body: string | null
  attachments: Attachment[]
  createdAt: string
}

interface WireEvent extends WireReply {
  type: ActivityType
  target: string | null
  replies: WireReply[]
}

type WireIssue = Omit<Issue, 'kind' | 'activity' | 'linkedPullRequests' | 'blockedBy' | 'blocking' | 'related'> & {
  /** Present on a single issue; omitted from lists. */
  activity?: WireEvent[]
}

type WireNotification = Omit<IssueNotification, 'time' | 'actor'> & {
  createdAt: string
  actor: Named | null
}

// ---------------------------------------------------------------------------
// Converting between API and UI shapes

const MINUTE = 60_000
const HOUR = 60 * MINUTE
const DAY = 24 * HOUR
const shortDate = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric' })

/** "now", "12m", "3h", "5d", then a date once it is more than a month old. */
function relativeTime(iso: string) {
  const then = new Date(iso)
  const elapsed = Date.now() - then.getTime()
  if (elapsed < MINUTE) return 'now'
  if (elapsed < HOUR) return `${Math.floor(elapsed / MINUTE)}m`
  if (elapsed < DAY) return `${Math.floor(elapsed / HOUR)}h`
  if (elapsed < 30 * DAY) return `${Math.floor(elapsed / DAY)}d`
  return shortDate.format(then)
}

const actorName = (actor: Named | null) => actor?.name ?? 'Deleted user'

function toEvent(event: WireEvent): ActivityEvent {
  return {
    id: event.id,
    type: event.type,
    actor: actorName(event.actor),
    time: relativeTime(event.createdAt),
    target: event.target ?? undefined,
    body: event.body ?? undefined,
    attachments: event.attachments,
    replies: event.replies.map((reply) => ({
      id: reply.id,
      actor: actorName(reply.actor),
      body: reply.body ?? '',
      time: relativeTime(reply.createdAt),
      attachments: reply.attachments,
    })),
  }
}

function toIssue(issue: WireIssue): Issue {
  return {
    kind: 'issue',
    key: issue.key,
    teamId: issue.teamId,
    title: issue.title,
    description: issue.description,
    status: issue.status,
    priority: issue.priority,
    assignee: issue.assignee,
    deadline: issue.deadline,
    project: issue.project,
    labels: issue.labels,
    // The backend does not store these relations yet.
    linkedPullRequests: [],
    blockedBy: [],
    blocking: [],
    related: [],
    activity: (issue.activity ?? []).map(toEvent),
  }
}

/** The API takes ids where the UI holds `{ id, name }` objects. */
function toIssueBody({ assignee, project, labels, ...rest }: IssuePatch & Partial<IssueDraft>) {
  return {
    ...rest,
    ...(assignee === undefined ? {} : { assigneeId: assignee?.id ?? null }),
    ...(project === undefined ? {} : { projectId: project?.id ?? null }),
    ...(labels === undefined ? {} : { labelIds: labels.map((label) => label.id) }),
  }
}

// ---------------------------------------------------------------------------
// Endpoints

export const api = {
  /** The current session, or null when nobody is signed in. */
  getSession: (): Promise<Session | null> =>
    request<Session>('GET', '/auth/session').catch((error: unknown) => {
      if (error instanceof UnauthorizedError) return null
      throw error
    }),

  signIn: (input: { email: string; password: string }) =>
    request<Session>('POST', '/auth/sign-in', input),

  /** Creates an account with a new workspace, or joining one when `inviteToken` is given. */
  signUp: (
    input: { name: string; email: string; password: string } & (
      | { workspaceName: string }
      | { inviteToken: string }
    ),
  ) => request<Session>('POST', '/auth/sign-up', input),

  signOut: () => request<void>('POST', '/auth/sign-out'),

  listWorkspaces: () => request<WorkspaceSummary[]>('GET', '/workspaces'),
  switchWorkspace: (workspaceId: string) =>
    request<Session>('POST', '/workspaces/switch', { workspaceId }),

  /** Which workspace an invite link leads to. Works without being signed in. */
  getInvite: (token: string) =>
    request<{ workspace: { name: string } }>('GET', `/auth/invites/${segment(token)}`),
  /** Joins the invite's workspace as the signed-in user and switches to it. */
  acceptInvite: (token: string) => request<Session>('POST', '/invites/accept', { token }),
  listInvites: () => request<Invite[]>('GET', '/invites'),
  createInvite: () => request<CreatedInvite>('POST', '/invites'),
  revokeInvite: (id: string) => request<void>('DELETE', `/invites/${segment(id)}`),

  listMembers: () => request<Member[]>('GET', '/members'),
  removeMember: (userId: string) => request<void>('DELETE', `/members/${segment(userId)}`),

  listTeams: () => request<Team[]>('GET', '/teams'),
  joinTeam: (id: string) => request<Team>('POST', `/teams/${segment(id)}/join`),
  createTeam: (team: { name: string; key: string }) => request<Team>('POST', '/teams', team),

  listLabels: () => request<Named[]>('GET', '/labels'),
  createLabel: (name: string) => request<Named>('POST', '/labels', { name }),
  listProjects: () => request<Named[]>('GET', '/projects'),
  createProject: (name: string) => request<Named>('POST', '/projects', { name }),

  /** All issues, or one team's when `teamId` is given. List items have no activity. */
  listIssues: async (teamId?: string) => {
    const query = teamId ? `?teamId=${segment(teamId)}` : ''
    return (await request<WireIssue[]>('GET', `/issues${query}`)).map(toIssue)
  },

  getIssue: async (key: string) => toIssue(await request<WireIssue>('GET', `/issues/${segment(key)}`)),

  createIssue: async (draft: IssueDraft) =>
    toIssue(await request<WireIssue>('POST', '/issues', toIssueBody(draft))),

  updateIssue: async (key: string, patch: IssuePatch) =>
    toIssue(await request<WireIssue>('PATCH', `/issues/${segment(key)}`, toIssueBody(patch))),

  deleteIssue: (key: string) => request<void>('DELETE', `/issues/${segment(key)}`),

  /** Adds a comment or reply and returns the issue with its updated timeline. */
  addComment: async (key: string, body: CommentBody) =>
    toIssue(await request<WireIssue>('POST', `/issues/${segment(key)}/comments`, body)),

  listNotifications: async (): Promise<IssueNotification[]> =>
    (await request<WireNotification[]>('GET', '/notifications')).map(
      ({ createdAt, actor, ...notification }) => ({
        ...notification,
        time: relativeTime(createdAt),
        actor: actorName(actor),
      }),
    ),

  setNotificationRead: (id: string, read: boolean) =>
    request<void>('PATCH', `/notifications/${segment(id)}`, { read }),
  markAllNotificationsRead: () => request<void>('POST', '/notifications/read-all'),
  deleteNotification: (id: string) => request<void>('DELETE', `/notifications/${segment(id)}`),
  /** Deletes every notification, or only the ones already read. */
  deleteNotifications: (scope: 'all' | 'read') =>
    request<void>('DELETE', `/notifications?scope=${scope}`),
}
