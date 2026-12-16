/**
 * The only place the app talks to the backend. Each function calls one endpoint
 * and converts the response into the shapes the UI components use.
 *
 * The UI still identifies people, labels and projects by name, while the API
 * uses ids; `queries.ts` translates between the two before calling in here.
 */
import type {
  ActivityEvent,
  ActivityType,
  Attachment,
  Issue,
  IssuePriority,
  IssueStatus,
} from '@/lib/inbox-data'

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

// ---------------------------------------------------------------------------
// Shapes

export interface Session {
  user: { id: string; name: string; email: string }
  workspace: { id: string; name: string; slug: string }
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
  /** Short prefix for the team's issue keys, e.g. `ENG` in `ENG-142`. */
  key: string
  icon: TeamIconName
  /** Any CSS colour. */
  color: string
  /** Whether the signed-in user is a member. */
  joined: boolean
}

/** A person, label or project as the API lists them. */
export interface Named {
  id: string
  name: string
}

/** What the create-issue dialog collects. People and labels are names here. */
export interface IssueDraft {
  teamId: string
  title: string
  description?: string
  status?: IssueStatus
  priority?: IssuePriority
  assignee?: string | null
  labels?: string[]
}

/** Fields of an issue the UI can change. People, labels and projects are names here. */
export type IssuePatch = Partial<
  Pick<
    Issue,
    'title' | 'description' | 'status' | 'priority' | 'assignee' | 'deadline' | 'project' | 'labels'
  >
>

/** The body of `POST /issues`, with ids. */
export interface IssueCreateBody {
  teamId: string
  title: string
  description?: string
  status?: IssueStatus
  priority?: IssuePriority
  assigneeId?: string | null
  labelIds?: string[]
}

/** The body of `PATCH /issues/:key`, with ids. */
export interface IssueUpdateBody {
  title?: string
  description?: string
  status?: IssueStatus
  priority?: IssuePriority
  assigneeId?: string | null
  projectId?: string | null
  deadline?: string | null
  labelIds?: string[]
}

export interface CommentBody {
  body: string
  attachments: Attachment[]
  /** Set to reply to a comment instead of adding a new one. */
  parentId?: string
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

interface WireIssue {
  key: string
  teamId: string
  title: string
  description: string
  status: IssueStatus
  priority: IssuePriority
  deadline: string | null
  assignee: Named | null
  project: Named | null
  labels: Named[]
  /** Present on a single issue; omitted from lists. */
  activity?: WireEvent[]
}

// ---------------------------------------------------------------------------
// Converting responses for the UI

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
    assignee: issue.assignee?.name ?? null,
    deadline: issue.deadline,
    project: issue.project?.name ?? null,
    labels: issue.labels.map((label) => label.name),
    // The backend does not store these relations yet.
    linkedPullRequests: [],
    blockedBy: [],
    blocking: [],
    related: [],
    activity: (issue.activity ?? []).map(toEvent),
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

  signUp: (input: { name: string; email: string; password: string; workspaceName: string }) =>
    request<Session>('POST', '/auth/sign-up', input),

  signOut: () => request<void>('POST', '/auth/sign-out'),

  listTeams: () => request<Team[]>('GET', '/teams'),
  joinTeam: (id: string) => request<Team>('POST', `/teams/${encodeURIComponent(id)}/join`),
  createTeam: (name: string) => request<Team>('POST', '/teams', { name }),

  listMembers: () => request<Named[]>('GET', '/members'),
  listLabels: () => request<Named[]>('GET', '/labels'),
  listProjects: () => request<Named[]>('GET', '/projects'),

  /** All issues, or one team's when `teamId` is given. List items have no activity. */
  listIssues: async (teamId?: string) => {
    const query = teamId ? `?teamId=${encodeURIComponent(teamId)}` : ''
    return (await request<WireIssue[]>('GET', `/issues${query}`)).map(toIssue)
  },

  getIssue: async (key: string) =>
    toIssue(await request<WireIssue>('GET', `/issues/${encodeURIComponent(key)}`)),

  createIssue: async (body: IssueCreateBody) =>
    toIssue(await request<WireIssue>('POST', '/issues', body)),

  updateIssue: async (key: string, body: IssueUpdateBody) =>
    toIssue(await request<WireIssue>('PATCH', `/issues/${encodeURIComponent(key)}`, body)),

  /** Adds a comment or reply and returns the issue with its updated timeline. */
  addComment: async (key: string, body: CommentBody) =>
    toIssue(
      await request<WireIssue>('POST', `/issues/${encodeURIComponent(key)}/comments`, body),
    ),
}
