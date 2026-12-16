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
  /** Whether the user administers the whole Sprout instance. */
  isAdmin: boolean
  /** False for accounts that have only ever signed in through single sign-on. */
  hasPassword: boolean
}

/** What the sign-in and sign-up pages need to know before anyone has signed in. */
export interface AuthConfig {
  allowSignUp: boolean
  allowPasswordSignIn: boolean
  /** Single sign-on providers to offer. */
  providers: { slug: string; name: string }[]
}

export interface InstanceSettings {
  allowSignUp: boolean
  allowPasswordSignIn: boolean
}

/** A single sign-on provider as an administrator sees it. The client secret is never sent back. */
export interface OidcProvider {
  id: string
  slug: string
  name: string
  issuer: string
  clientId: string
  scopes: string
  enabled: boolean
  createAccounts: boolean
  /** The address to register with the provider as its redirect URI. */
  callbackUrl: string
}

export interface OidcProviderInput {
  name: string
  issuer: string
  clientId: string
  clientSecret: string
  scopes: string
  enabled: boolean
  createAccounts: boolean
}

export interface InstanceUser extends Named {
  email: string
  isAdmin: boolean
  createdAt: string
}

export interface WorkspaceSummary {
  id: string
  name: string
  slug: string
  role: WorkspaceRole
}

export interface Member extends Named {
  email: string
  username: string | null
  jobTitle: string | null
  /** Address of their profile picture, or null if they have none. */
  avatarUrl: string | null
  role: WorkspaceRole
}

/** The parts of your account you can edit on the profile page. */
export interface Profile {
  name: string
  email: string
  username: string | null
  jobTitle: string | null
  avatarUrl: string | null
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

/** An app's request to be connected through OAuth, as it arrives in the consent page's address. */
export interface ConnectRequest {
  clientId: string
  redirectUri: string
  responseType: string
  codeChallenge: string
  codeChallengeMethod: string
}

/** One place the account is signed in. */
export interface AccountSession {
  id: string
  /** True for the session making the request. */
  current: boolean
  /** The browser's User-Agent at sign-in; null for sessions older than this feature. */
  userAgent: string | null
  ipAddress: string | null
  createdAt: string
  lastActiveAt: string | null
}

/** An app the user has connected, such as an MCP client. */
export interface ConnectedApp {
  id: string
  app: string
  workspace: string
  createdAt: string
  lastUsedAt: string | null
}

/** A personal access token for scripts and MCP clients. Acts as its owner in one workspace. */
export interface ApiToken {
  id: string
  name: string
  createdAt: string
  lastUsedAt: string | null
}

/** A newly created token. `token` is the secret and cannot be retrieved again. */
export interface CreatedApiToken extends ApiToken {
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
  project?: Named | null
  labels?: Named[]
}

export type ProjectStatus = 'planned' | 'in_progress' | 'completed' | 'cancelled'

/** A named piece of work that issues from any team can belong to. */
export interface Project extends Named {
  description: string
  status: ProjectStatus
  lead: Named | null
  /** `YYYY-MM-DD`, or null. */
  targetDate: string | null
  createdAt: string
  /** How many issues it has, and how many of those are done. */
  issueCount: number
  doneCount: number
  /** The teams it belongs to, and so is listed under. */
  teams: (Named & { key: string })[]
}

/** Fields of a project that can be set. `lead` is sent as its id. */
export interface ProjectInput {
  name: string
  description?: string
  status?: ProjectStatus
  lead?: Named | null
  targetDate?: string | null
  /** Ids of the teams it belongs to. When updating, replaces the whole set. */
  teamIds?: string[]
}

const toProjectBody = ({ lead, ...rest }: Partial<ProjectInput>) => ({
  ...rest,
  ...(lead === undefined ? {} : { leadId: lead?.id ?? null }),
})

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

  /** Changes your name or email. Changing the email needs `currentPassword`. */
  getProfile: () => request<Profile>('GET', '/account/profile'),
  /** `image` is a `data:` URL holding a PNG, JPEG or WebP. */
  uploadAvatar: (image: string) => request<Profile>('PUT', '/account/avatar', { image }),
  removeAvatar: () => request<Profile>('DELETE', '/account/avatar'),
  updateAccount: (input: {
    name?: string
    username?: string | null
    jobTitle?: string | null
    email?: string
    currentPassword?: string
  }) =>
    request<Session>('PATCH', '/account', input),
  /** Also signs the account out everywhere except this browser. */
  changePassword: (input: { currentPassword?: string; newPassword: string }) =>
    request<void>('POST', '/account/password', input),
  listSessions: () => request<AccountSession[]>('GET', '/account/sessions'),
  endSession: (id: string) => request<void>('DELETE', `/account/sessions/${segment(id)}`),
  signOutOthers: () => request<{ ended: number }>('POST', '/account/sign-out-others', {}),

  /** Checks an app's request to connect. Fails with a message for the user if it is not valid. */
  checkConnectRequest: (input: ConnectRequest) =>
    request<{ client: { name: string }; returnsTo: string }>('POST', '/oauth/authorize/check', input),
  /** Approves it for one workspace. Answers with the address to send the browser to. */
  approveConnectRequest: (input: ConnectRequest & { workspaceId: string; state?: string }) =>
    request<{ redirectTo: string }>('POST', '/oauth/authorize', input),
  listConnectedApps: () => request<ConnectedApp[]>('GET', '/oauth/grants'),
  disconnectApp: (id: string) => request<void>('DELETE', `/oauth/grants/${segment(id)}`),

  getAuthConfig: () => request<AuthConfig>('GET', '/auth/config'),

  // Administrators only
  getSettings: () => request<InstanceSettings>('GET', '/admin/settings'),
  updateSettings: (changes: Partial<InstanceSettings>) =>
    request<InstanceSettings>('PATCH', '/admin/settings', changes),
  listProviders: () => request<OidcProvider[]>('GET', '/admin/providers'),
  createProvider: (input: OidcProviderInput) => request<OidcProvider>('POST', '/admin/providers', input),
  /** Fields left out are unchanged; leave out `clientSecret` to keep the stored one. */
  updateProvider: (id: string, changes: Partial<OidcProviderInput>) =>
    request<OidcProvider>('PATCH', `/admin/providers/${segment(id)}`, changes),
  deleteProvider: (id: string) => request<void>('DELETE', `/admin/providers/${segment(id)}`),
  testProvider: (id: string) =>
    request<{ ok: boolean; message: string }>('POST', `/admin/providers/${segment(id)}/test`, {}),
  listUsers: () => request<InstanceUser[]>('GET', '/admin/users'),
  setAdmin: (id: string, isAdmin: boolean) =>
    request<InstanceUser>('PATCH', `/admin/users/${segment(id)}`, { isAdmin }),

  listTokens: () => request<ApiToken[]>('GET', '/tokens'),
  createToken: (name: string) => request<CreatedApiToken>('POST', '/tokens', { name }),
  revokeToken: (id: string) => request<void>('DELETE', `/tokens/${segment(id)}`),

  listMembers: () => request<Member[]>('GET', '/members'),
  removeMember: (userId: string) => request<void>('DELETE', `/members/${segment(userId)}`),

  listTeams: () => request<Team[]>('GET', '/teams'),
  joinTeam: (id: string) => request<Team>('POST', `/teams/${segment(id)}/join`),
  createTeam: (team: { name: string; key: string }) => request<Team>('POST', '/teams', team),

  listLabels: () => request<Named[]>('GET', '/labels'),
  createLabel: (name: string) => request<Named>('POST', '/labels', { name }),
  /** All projects, or with `teamId` those the team has issues in, counting only its issues. */
  listProjects: (teamId?: string) =>
    request<Project[]>('GET', `/projects${teamId ? `?teamId=${segment(teamId)}` : ''}`),
  getProject: (id: string) => request<Project>('GET', `/projects/${segment(id)}`),
  createProject: (input: ProjectInput) => request<Project>('POST', '/projects', toProjectBody(input)),
  updateProject: (id: string, changes: Partial<ProjectInput>) =>
    request<Project>('PATCH', `/projects/${segment(id)}`, toProjectBody(changes)),

  /** All issues, or only one team's or one project's. List items have no activity. */
  listIssues: async (filter: { teamId?: string; projectId?: string } = {}) => {
    const params = new URLSearchParams()
    if (filter.teamId) params.set('teamId', filter.teamId)
    if (filter.projectId) params.set('projectId', filter.projectId)
    const query = params.size ? `?${params}` : ''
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
