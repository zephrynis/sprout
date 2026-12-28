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
  IssueRef,
  IssueStatus,
  ListedIssue,
  Named,
  Person,
  PullRequestRef,
  PullRequestState,
  SubIssue,
  WorkspaceStatus,
} from '@/lib/types'
import type { AgentVerdict } from './pull-requests'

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

/** The server's message when it is one meant for the user, otherwise a generic one. */
export const messageOf = (error: unknown, fallback: string) =>
  error instanceof ApiError && error.status < 500 && error.status !== 401 ? error.message : fallback

/** Calls one endpoint. Also used by `pull-requests.ts`, which holds that feature's endpoints. */
export async function request<T>(method: string, path: string, body?: unknown, headers: Record<string, string> = {}): Promise<T> {
  const response = await fetch(`/api${path}`, {
    method,
    headers: body === undefined ? headers : { 'Content-Type': 'application/json', ...headers },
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

/** Sends a file to wherever the API says, which can be a bucket. Returns the ID to attach it with. */
async function uploadAttachment(issueKey: string, file: File) {
  const { id, uploadUrl } = await request<{ id: string; uploadUrl: string }>('POST', `/issues/${segment(issueKey)}/attachments`, {
    name: file.name,
    size: file.size,
  })
  const response = await fetch(uploadUrl, { method: 'PUT', headers: { 'Content-Type': 'application/octet-stream' }, body: file })
  if (!response.ok) throw new ApiError(response.status, 'upload_failed', `${file.name} could not be uploaded.`)
  return id
}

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
  /** Whether owners may make a project public. */
  allowPublicProjects: boolean
  /** Single sign-on providers to offer. */
  providers: { slug: string; name: string }[]
}

export interface InstanceSettings {
  allowSignUp: boolean
  allowPasswordSignIn: boolean
  /** Turning this off makes every public project private again. */
  allowPublicProjects: boolean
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

/** A single sign-on provider linked to your account. */
export interface LinkedSignIn {
  id: string
  /** The provider's slug. */
  provider: string
  name: string
  /** False while an administrator has it turned off. */
  enabled: boolean
  createdAt: string
}

export type ConnectionOwner = 'personal' | 'workspace'
export type ConnectionAccess = 'act' | 'identify'
/** `oauth`: you sign in. `app`: an app installed on an account. `token`: you paste one. */
export type ConnectionMethod = 'oauth' | 'app' | 'token'
/** `failing` may recover by itself; `expired` needs someone to reconnect. */
export type ConnectionStatus = 'active' | 'failing' | 'expired'

/** An outside service that can be connected, and how. */
export interface AvailableIntegration {
  id: string
  /** Which kind of service it is, e.g. "github". */
  provider: string
  name: string
  baseUrl: string
  /** The best way first. Empty when an owner of that kind cannot connect it. */
  methods: Record<ConnectionOwner, ConnectionMethod[]>
  token: {
    url: string
    permissions: string[]
    /** For your own token that Sprout may also act with. */
    actUrl: string
    actPermissions: string[]
    hint: string
  }
  signInWarning: string | null
}

/** What everyone who can see a connection is told. */
export interface ConnectionSummary {
  id: string
  name: string
  method: ConnectionMethod
  status: ConnectionStatus
  integration: { id: string; name: string; provider: string; baseUrl: string; enabled: boolean }
}

/** A connection as the person who manages it sees it. Its credentials are never sent back. */
export interface Connection extends ConnectionSummary {
  /** Null when the token is not allowed to say whose it is. */
  accountName: string | null
  /** For your own: whether Sprout may act with it, or only know whose it is. */
  access: ConnectionAccess | null
  scopes: string | null
  /** When a pasted token stops working, if the service says. */
  expiresAt: string | null
  /** For an installed app: how many repositories were chosen. */
  repositoryCount: number | null
  lastError: string | null
  lastCheckedAt: string | null
  lastUsedAt: string | null
  createdBy: string | null
  createdAt: string
}

export interface Repository {
  id: string
  name: string
  url: string | null
  private: boolean
  defaultBranch: string | null
}

export interface RepositoryList {
  repositories: Repository[]
  truncated: boolean
  note?: string
  /** Ids of those whose pull requests the workspace shows. */
  shown?: string[]
}

/** Choosing what an installed app may read, after signing in at the service. */
export interface AppSetup {
  integration: { id: string; name: string; provider: string }
  installations: { id: string; accountName: string; suspended: boolean }[]
  installUrl: string
}

/** An integration as an administrator sees it. */
export interface Integration {
  id: string
  provider: string
  name: string
  baseUrl: string
  allowPrivateNetwork: boolean
  enabled: boolean
  /** Whether people may change pull requests there from Sprout. */
  actionsEnabled: boolean
  /** False where that has never been tried on a real server. */
  actionsProven: boolean
  clientId: string | null
  app: { name: string; url: string | null } | null
  /** Null until Sprout knows its own address. */
  callbackUrl: string | null
  connections: { personal: number; workspace: number }
}

export interface IntegrationProvider {
  id: string
  name: string
  /** Null when an address must be entered. */
  defaultUrl: string | null
  /** `app`: Sprout can create one. `oauth`: an application registered there by hand. */
  signIn: 'app' | 'oauth' | null
}

export interface IntegrationSettings {
  encryption: { enabled: boolean; previousKey: 'in_use' | 'unused' | null }
  hasPublicAddress: boolean
  providers: IntegrationProvider[]
  integrations: Integration[]
}

export interface IntegrationInput {
  provider?: string
  name: string
  baseUrl?: string
  allowPrivateNetwork: boolean
  enabled: boolean
  actionsEnabled?: boolean
  clientId?: string
  clientSecret?: string
}

/** What a GitHub App still needs for pull requests. */
export interface AppStatus {
  /** What the app itself does not ask for yet. */
  permissions: string[]
  events: string[]
  hasWebhook: boolean
  /** Accounts that have not approved everything yet, and what they lack. */
  accounts: { name: string | null; waiting: string[] }[]
  settingsUrl: string | null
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

export interface Team {
  id: string
  name: string
  /**
   * The team's ID, chosen by its creator: 2 to 10 upper-case letters and digits.
   * It prefixes issue keys (`ENG` in `ENG-142`) and appears in the team's URLs.
   */
  key: string
  /** The name of a built-in icon, an emoji, or an image as a `data:` URL. */
  icon: string
  /** What a built-in icon is drawn in: a hex colour, such as `#22d3ee`. */
  color: string
  /** Whether merging a pull request that says it closes an issue moves that to Done. */
  closeOnMerge: boolean
  /** Whether the signed-in user is a member. */
  joined: boolean
}

/** What the create-issue dialog collects. */
export interface IssueDraft {
  teamId: string
  title: string
  description?: string
  /** Without one it gets the workspace's default. */
  statusId?: string
  priority?: IssuePriority
  assignee?: Named | null
  project?: Named | null
  labels?: Named[]
  /** Makes it a sub-issue of this one. */
  parent?: IssueRef | null
}

export type ProjectStatus = 'planned' | 'in_progress' | 'completed' | 'cancelled'

/** What everyone who can see a project is told about it. */
export interface ProjectOverview extends Named {
  description: string
  status: ProjectStatus
  lead: Person | null
  /** `YYYY-MM-DD`, or null. */
  targetDate: string | null
  createdAt: string
  /** How many issues it has, and how many of those are done. */
  issueCount: number
  doneCount: number
}

/** A named piece of work that issues from any team can belong to. */
export interface Project extends ProjectOverview {
  lead: Named | null
  /** When it was made readable for anyone on the internet, or null if it is private. */
  publicSince: string | null
  /** The teams it belongs to, and so is listed under. */
  teams: (Named & { key: string })[]
}

export type PublicTeam = Omit<Team, 'joined' | 'closeOnMerge'>
export type TeamChanges = Partial<Pick<Team, 'name' | 'icon' | 'color' | 'closeOnMerge'>>

/** A public project, as anyone sees it without signing in. */
export interface PublicProject {
  workspace: { name: string }
  project: ProjectOverview & { teams: PublicTeam[] }
  issues: ListedIssue[]
  /** Whether there are more issues than were sent. */
  truncated: boolean
}

/** An issue in a public project. */
export interface PublicIssue extends ListedIssue {
  description: string
  team: PublicTeam
  activity: ActivityEvent[]
  /** Only those from public repositories. */
  pullRequests: (PullRequestRef & { url: string })[]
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
    | 'title'
    | 'description'
    | 'status'
    | 'statusId'
    | 'statusName'
    | 'statusPosition'
    | 'priority'
    | 'assignee'
    | 'deadline'
    | 'project'
    | 'labels'
    | 'parent'
  >
> & {
  /** Moving an issue into a public project is refused without this. */
  confirmPublic?: boolean
}

/** The API accepts no more than this. */
export const MAX_ATTACHMENTS = 20
export const MAX_ATTACHMENT_BYTES = 25 * 1024 * 1024

export interface CommentBody {
  body: string
  files: File[]
  /** Set to reply to a comment instead of adding a new one. */
  parentId?: string
}

/** What happened to a pull request. */
export type PullRequestEvent =
  | 'review_requested'
  | 'approved'
  | 'changes_requested'
  | 'reviewed'
  | 'commented'
  | 'checks_failed'
  | 'merged'
  | 'closed'
  | 'opened'
  | 'auto_merge_stopped'

/** One entry in the inbox about a pull request. */
export interface PullRequestNotification {
  id: string
  type: 'pull_request'
  event: PullRequestEvent
  read: boolean
  time: string
  /** The account that caused it, or null when nobody in particular did. */
  actor: string | null
  pullRequest: { id: string; number: number; title: string; state: PullRequestState; repository: string }
}

/** One entry in the inbox about a run you started, which has ended. */
export interface AgentNotification {
  id: string
  type: 'agent'
  /** `needs_you`: another run cannot work until you have done something. */
  event: 'finished' | 'failed' | 'needs_you'
  read: boolean
  time: string
  run: {
    id: string
    kind: 'work' | 'review'
    /** The issue's key, or `#12` for a review. */
    issueKey: string
    /** Of a review that was posted. */
    verdict: AgentVerdict | null
    state: 'done' | 'failed' | 'stopped' | 'timed_out'
    endReason: string | null
    /** Someone has to say whether its branches are the run's. */
    hasUnclearPush: boolean
    startedAt: string | null
    endedAt: string | null
    /** Null once the workspace no longer shows it. */
    repository: string | null
    pullRequest: { id: string; number: number } | null
    /** The number of the pull request it went on with. Null if it began anew. */
    follows: number | null
  }
  /** Null once it was deleted. */
  issue: { key: string; title: string; status: IssueStatus } | null
}

export type InboxNotification = IssueNotification | PullRequestNotification | AgentNotification

/** Which news about pull requests reaches someone's inbox. */
export interface NotificationSettings {
  pullRequestComments: boolean
  pullRequestChecks: boolean
  pullRequestActivity: boolean
}

/**
 * An attempt to sign in to Claude Code. One that succeeds is gone, and the account is connected.
 * With `unknown` it has ended, but it could not be checked whether a sign-in was saved.
 */
export interface ClaudeSignIn {
  id: string
  state: 'waiting' | 'failed' | 'cancelled' | 'timed_out' | 'unknown'
  /** What the program printed. Plain text. */
  output: string
}

export interface ClaudeAccount {
  /**
   * Sent along with whatever changes the account, which is refused if it has changed since. Also names
   * whose account it is, so two people never have the same one.
   */
  revision: string
  status: 'disconnected' | 'connected' | 'expired'
  /** As the program names it, e.g. "Claude Max". */
  kind: string | null
  expiresAt: string | null
  signIn: ClaudeSignIn | null
}

export interface AgentAccounts {
  /** Whether this installation can run agents at all. */
  installed: boolean
  /** Null if it cannot. */
  claude: ClaudeAccount | null
}

/** One entry in the inbox about an issue. */
export interface IssueNotification {
  id: string
  type: 'assignment' | 'mention' | 'comment' | 'status'
  read: boolean
  /** Short relative time, e.g. "12m". */
  time: string
  /** Name of who caused it. Says so if that was an agent. */
  actor: string
  /** Set if an agent did it for someone: its run. */
  agentRunId: string | null
  /** The entry in the issue's activity that it is about. */
  eventId: string
  /** For comments: whether it was a reply to a comment. */
  isReply: boolean
  /** For status changes: the new status's name. */
  target: string | null
  issue: { key: string; title: string; status: IssueStatus }
}

interface WireAuthor {
  actor: Person | null
  /** Set if an agent did it for the actor. */
  agentRunId?: string | null
  /** Sent instead of the run on public pages. */
  isAgent?: boolean
}

interface WireReply extends WireAuthor {
  id: string
  body: string | null
  attachments: Attachment[]
  createdAt: string
}

interface WireEvent extends WireReply {
  type: ActivityType
  /** Set if merging this pull request did it. Left out on public pages. */
  mergedPullRequest?: { id: string; number: number } | null
  target: string | null
  replies: WireReply[]
}

type WireIssue = Omit<Issue, 'activity' | 'subIssues' | 'linkedPullRequests' | 'blockedBy' | 'blocking' | 'related'> & {
  /** These are present on a single issue; omitted from lists. */
  activity?: WireEvent[]
  subIssues?: SubIssue[]
  pullRequests?: PullRequestRef[]
}

interface WirePublicIssue {
  workspace: { name: string }
  project: Named
  issue: Omit<PublicIssue, 'activity'> & { activity: WireEvent[] }
}

type WirePullRequestNotification = Omit<PullRequestNotification, 'time' | 'actor'> & {
  createdAt: string
  actor: { name: string } | null
}

type WireNotification = Omit<IssueNotification, 'time' | 'actor'> & {
  createdAt: string
  actor: Named | null
}

type WireAgentNotification = Omit<AgentNotification, 'time'> & { createdAt: string }

// ---------------------------------------------------------------------------
// Converting between API and UI shapes

const MINUTE = 60_000
const HOUR = 60 * MINUTE
const DAY = 24 * HOUR
const shortDate = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric' })

/** "now", "12m", "3h", "5d", then a date once it is more than a month old. */
export function relativeTime(iso: string) {
  const then = new Date(iso)
  const elapsed = Date.now() - then.getTime()
  if (elapsed < MINUTE) return 'now'
  if (elapsed < HOUR) return `${Math.floor(elapsed / MINUTE)}m`
  if (elapsed < DAY) return `${Math.floor(elapsed / HOUR)}h`
  if (elapsed < 30 * DAY) return `${Math.floor(elapsed / DAY)}d`
  return shortDate.format(then)
}

/** What `relativeTime` gave, for use in a sentence: "just now", "5d ago", or the date as it is. */
export function timeInWords(time: string) {
  if (time === 'now') return 'just now'
  return /^\d+[mhd]$/.test(time) ? `${time} ago` : time
}

/** An agent acts for the person who started it, and is never shown as them. */
function toAuthor({ actor, agentRunId, isAgent = Boolean(agentRunId) }: WireAuthor) {
  const name = actor?.name ?? 'Someone'
  return { actor: isAgent ? `Agent for ${name}` : name, isAgent, agentRunId: agentRunId ?? undefined }
}

function toEvent(event: WireEvent): ActivityEvent {
  return {
    id: event.id,
    type: event.type,
    ...toAuthor(event),
    mergedPullRequest: event.mergedPullRequest ?? undefined,
    time: relativeTime(event.createdAt),
    target: event.target ?? undefined,
    body: event.body ?? undefined,
    attachments: event.attachments,
    replies: event.replies.map((reply) => ({
      id: reply.id,
      ...toAuthor(reply),
      body: reply.body ?? '',
      time: relativeTime(reply.createdAt),
      attachments: reply.attachments,
    })),
  }
}

function toIssue(issue: WireIssue): Issue {
  return {
    key: issue.key,
    teamId: issue.teamId,
    title: issue.title,
    description: issue.description,
    status: issue.status,
    statusId: issue.statusId,
    statusName: issue.statusName,
    statusPosition: issue.statusPosition,
    priority: issue.priority,
    assignee: issue.assignee,
    deadline: issue.deadline,
    project: issue.project,
    labels: issue.labels,
    createdAt: issue.createdAt,
    updatedAt: issue.updatedAt,
    parent: issue.parent,
    subIssueCount: issue.subIssueCount,
    subIssueDoneCount: issue.subIssueDoneCount,
    subIssues: issue.subIssues ?? [],
    linkedPullRequests: issue.pullRequests ?? [],
    // The backend does not store these relations yet.
    blockedBy: [],
    blocking: [],
    related: [],
    activity: (issue.activity ?? []).map(toEvent),
  }
}

/** The API takes ids where the UI holds `{ id, name }` objects or what a status looks like, and the key of the parent. */
function toIssueBody({
  assignee,
  project,
  labels,
  parent,
  status: _status,
  statusName: _statusName,
  statusPosition: _statusPosition,
  ...rest
}: IssuePatch & Partial<IssueDraft>) {
  return {
    ...rest,
    ...(assignee === undefined ? {} : { assigneeId: assignee?.id ?? null }),
    ...(project === undefined ? {} : { projectId: project?.id ?? null }),
    ...(labels === undefined ? {} : { labelIds: labels.map((label) => label.id) }),
    ...(parent === undefined ? {} : { parentKey: parent?.key ?? null }),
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

  /**
   * An account that is in no workspace is refused with `no_workspace`, unless it also names one to
   * create or sends an invite to join one.
   */
  signIn: (input: { email: string; password: string; workspaceName?: string; inviteToken?: string }) =>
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

  listLinkedSignIns: () =>
    request<{ identities: LinkedSignIn[]; available: { slug: string; name: string }[] }>('GET', '/account/identities'),
  /** Answers with the address to send the browser to. */
  linkSignIn: (provider: string) => request<{ redirectTo: string }>('POST', '/account/identities/link', { provider }),
  unlinkSignIn: (id: string) => request<void>('DELETE', `/account/identities/${segment(id)}`),

  // A person's own sign-in to Claude Code
  getAgentAccounts: () => request<AgentAccounts>('GET', '/account/agents'),
  // Each of these takes the revision of the account that the person was looking at.
  startClaudeSignIn: (input: { method: 'subscription' | 'console'; revision: string }) =>
    request<AgentAccounts>('POST', '/account/agents/claude/sign-in', input),
  enterClaudeCode: (input: { code: string; revision: string }) =>
    request<void>('POST', '/account/agents/claude/sign-in/code', input),
  cancelClaudeSignIn: (revision: string) => request<AgentAccounts>('POST', '/account/agents/claude/sign-in/cancel', { revision }),
  dismissClaudeSignIn: (revision: string) =>
    request<AgentAccounts>('DELETE', `/account/agents/claude/sign-in?revision=${segment(revision)}`),
  disconnectClaude: (revision: string) =>
    request<{ output: string }>('DELETE', `/account/agents/claude?revision=${segment(revision)}`),

  // Connections to outside services
  listAvailableIntegrations: () =>
    request<{ enabled: boolean; integrations: AvailableIntegration[] }>('GET', '/connections/integrations'),
  /** Members who are not owners only get the summary of a workspace's connections. */
  listConnections: (owner: ConnectionOwner) =>
    request<(ConnectionSummary & Partial<Connection>)[]>('GET', `/connections?owner=${owner}`),
  connectWithToken: (input: { integrationId: string; owner: ConnectionOwner; token: string; name?: string; access?: ConnectionAccess }) =>
    request<Connection>('POST', '/connections', input),
  /** Starts signing in at the service. Answers with the address to send the browser to. */
  authorizeConnection: (input: { integrationId: string; owner: ConnectionOwner; connectionId?: string; access?: ConnectionAccess }) =>
    request<{ redirectTo: string }>('POST', '/connections/authorize', input),
  updateConnection: (id: string, changes: { name?: string; token?: string; access?: ConnectionAccess }) =>
    request<Connection>('PATCH', `/connections/${segment(id)}`, changes),
  testConnection: (id: string) => request<Connection>('POST', `/connections/${segment(id)}/test`, {}),
  /** `manageUrl` is where to remove Sprout's access by hand, when the service was not able to. */
  disconnect: (id: string) =>
    request<{ revoked: boolean; manageUrl: string | null }>('DELETE', `/connections/${segment(id)}`),
  listRepositories: (id: string) => request<RepositoryList>('GET', `/connections/${segment(id)}/repositories`),
  getAppSetup: (id: string) => request<AppSetup>('GET', `/connections/setup/${segment(id)}`),
  /** `selected` are those already connected. */
  listInstallationRepositories: (setupId: string, installationId: string) =>
    request<RepositoryList & { selected: string[] }>(
      'GET',
      `/connections/setup/${segment(setupId)}/installations/${segment(installationId)}`,
    ),
  finishAppSetup: (setupId: string, input: { installationId: string; repositoryIds: string[] }) =>
    request<Connection>('POST', `/connections/setup/${segment(setupId)}`, input),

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
  getIntegrationSettings: () => request<IntegrationSettings>('GET', '/admin/integrations'),
  createIntegration: (input: IntegrationInput) => request<Integration>('POST', '/admin/integrations', input),
  /** Fields left out are unchanged; leave out `clientSecret` to keep the stored one. */
  updateIntegration: (id: string, changes: Partial<IntegrationInput>) =>
    request<Integration>('PATCH', `/admin/integrations/${segment(id)}`, changes),
  deleteIntegration: (id: string) => request<void>('DELETE', `/admin/integrations/${segment(id)}`),
  testIntegration: (id: string) =>
    request<{ ok: boolean; message: string }>('POST', `/admin/integrations/${segment(id)}/test`, {}),
  getAppStatus: (id: string) => request<AppStatus>('GET', `/admin/integrations/${segment(id)}/app-status`),
  /** Answers with a form to post to the service, which then shows the app to confirm. */
  startGitHubApp: (id: string, input: { public: boolean; organization?: string }) =>
    request<{ action: string; manifest: string }>('POST', `/admin/integrations/${segment(id)}/github-app`, input),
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
  leaveTeam: (id: string) => request<Team>('POST', `/teams/${segment(id)}/leave`),
  createTeam: (team: { name: string; key: string }) => request<Team>('POST', '/teams', team),
  updateTeam: (id: string, changes: TeamChanges) => request<Team>('PATCH', `/teams/${segment(id)}`, changes),
  listTeamMembers: (id: string) => request<Named[]>('GET', `/teams/${segment(id)}/members`),
  addTeamMember: (id: string, userId: string) =>
    request<void>('PUT', `/teams/${segment(id)}/members/${segment(userId)}`),
  removeTeamMember: (id: string, userId: string) =>
    request<void>('DELETE', `/teams/${segment(id)}/members/${segment(userId)}`),

  listLabels: () => request<Named[]>('GET', '/labels'),
  createLabel: (name: string) => request<Named>('POST', '/labels', { name }),
  listStatuses: () => request<WorkspaceStatus[]>('GET', '/statuses'),
  createStatus: (input: Pick<WorkspaceStatus, 'name' | 'category'>) => request<WorkspaceStatus>('POST', '/statuses', input),
  updateStatus: (id: string, changes: Partial<Pick<WorkspaceStatus, 'name' | 'category' | 'position'>>) =>
    request<void>('PATCH', `/statuses/${segment(id)}`, changes),
  deleteStatus: (id: string) => request<void>('DELETE', `/statuses/${segment(id)}`),
  /** All projects, or with `teamId` those the team has issues in, counting only its issues. */
  listProjects: (teamId?: string) =>
    request<Project[]>('GET', `/projects${teamId ? `?teamId=${segment(teamId)}` : ''}`),
  getProject: (id: string) => request<Project>('GET', `/projects/${segment(id)}`),
  createProject: (input: ProjectInput) => request<Project>('POST', '/projects', toProjectBody(input)),
  updateProject: (id: string, changes: Partial<ProjectInput>) =>
    request<Project>('PATCH', `/projects/${segment(id)}`, toProjectBody(changes)),

  setProjectPublic: (id: string, isPublic: boolean) =>
    request<Project>('PUT', `/projects/${segment(id)}/public`, { isPublic }),

  /** These two work without being signed in. */
  getPublicProject: (id: string) => request<PublicProject>('GET', `/public/projects/${segment(id)}`),
  getPublicIssue: async (projectId: string, key: string) => {
    const { issue, ...rest } = await request<WirePublicIssue>(
      'GET',
      `/public/projects/${segment(projectId)}/issues/${segment(key)}`,
    )
    return { ...rest, issue: { ...issue, activity: issue.activity.map(toEvent) } }
  },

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
  addComment: async (key: string, { files, ...comment }: CommentBody) => {
    const attachmentIds: string[] = []
    for (const file of files) attachmentIds.push(await uploadAttachment(key, file))
    return toIssue(await request<WireIssue>('POST', `/issues/${segment(key)}/comments`, { ...comment, attachmentIds }))
  },

  listNotifications: async (): Promise<InboxNotification[]> =>
    (
      await request<(WireNotification | WirePullRequestNotification | WireAgentNotification)[]>('GET', '/notifications?include=pull_requests,agents')
    ).map(
      (wire): InboxNotification => {
        const time = relativeTime(wire.createdAt)
        if (wire.type === 'agent') return { ...wire, time }
        if (wire.type === 'pull_request') return { ...wire, time, actor: wire.actor?.name ?? null }
        return { ...wire, time, actor: toAuthor(wire).actor }
      },
    ),
  getNotificationSettings: () => request<NotificationSettings>('GET', '/account/notifications'),
  updateNotificationSettings: (changes: Partial<NotificationSettings>) =>
    request<NotificationSettings>('PATCH', '/account/notifications', changes),

  setNotificationRead: (id: string, read: boolean) =>
    request<void>('PATCH', `/notifications/${segment(id)}`, { read }),
  markAllNotificationsRead: () => request<void>('POST', '/notifications/read-all'),
  deleteNotification: (id: string) => request<void>('DELETE', `/notifications/${segment(id)}`),
  /** Deletes every notification, or only the ones already read. */
  deleteNotifications: (scope: 'all' | 'read') =>
    request<void>('DELETE', `/notifications?scope=${scope}`),
}
