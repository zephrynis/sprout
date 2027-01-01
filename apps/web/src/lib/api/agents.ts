/** Agents: working on issues, their runs and logs, and a workspace's settings for them. */
import { type QueryClient, type QueryState, queryOptions, useMutation, useQueryClient } from '@tanstack/react-query'
import type { PullRequestRef, PullRequestState } from '@/lib/types'
import { useViewer, viewerIn } from '@/lib/session'
import { type AgentName, ApiError, request } from './client'
import type { AgentVerdict } from './pull-requests'

const segment = encodeURIComponent

// ---------------------------------------------------------------------------
// Shapes

export type RunState = 'queued' | 'preparing' | 'working' | 'done' | 'failed' | 'stopped' | 'timed_out'
/** Whether a branch only changes through pull requests. `unknown` is no reason to think so. */
export type Protection = 'protected' | 'missing' | 'unknown'

export interface RunPull extends Omit<PullRequestRef, 'repository'> {
  openedAt: string
}

/** What a review is about, and what came of it. */
export interface RunReview {
  number: number
  /** Null if the workspace no longer shows it. */
  pullRequest: { id: string; title: string; state: PullRequestState } | null
  /** Begun by the workspace's setting, after the run that opened the pull request. */
  isAutomatic: boolean
  /** Null until it begins. */
  commit: string | null
  /** Null until it is posted. */
  verdict: AgentVerdict | null
  findings: number | null
  /** Something was pushed since. */
  isOutdated: boolean
}

export interface AgentRun {
  id: string
  /** `work` on an issue, or `review` of a pull request. */
  kind: 'work' | 'review'
  /** The issue's key, or `#12` for a review. */
  issueKey: string
  review: RunReview | null
  /** The program that does it, and the model if someone chose one. */
  agent: { name: AgentName; title: string; model: string | null }
  /** Null once it was deleted. */
  issue: { key: string; title: string } | null
  state: RunState
  /** While it is prepared: null until the repository is being fetched, and `work` once that is done. */
  stage: 'fetch' | 'work' | null
  isStopping: boolean
  starter: { id: string; name: string } | null
  /** Only for people who can manage it. */
  endReason: string | null
  /** What the person looking has to do before another run of theirs can work. */
  needs: 'sign_in' | null
  canManage: boolean
  /** Nobody knows how a push ended, and someone who can manage the run has to look. */
  hasUnclearPush: boolean
  /** What the starter has to know about its pushes. */
  warnings: string[]
  /** False where agents do not publish: at other code hosts than github.com, and to repositories that are not public. */
  canPublish: boolean
  /** How long a run may take, unless the operator changed that. */
  usualMinutes: number
  /** The pull request it goes on with, and the run before it, if that is still there. Null for a run that began anew. */
  follows: { number: number; runId: string | null } | null
  /** How many repositories it may open as it needs them. 0: it has had its only one from the start. */
  canOpen: number
  /** Those it has opened and the workspace shows, with the pull requests that everyone here can see. */
  repositories: { id: string; name: string; isPrivate: boolean; pullRequests: RunPull[] }[]
  createdAt: string
  startedAt: string | null
  endedAt: string | null
}

/** What an issue's page shows about agents. */
export interface IssueAgents {
  /** Whether agents are installed, and on in this workspace. */
  isOn: boolean
  repositories: { id: string; name: string; canPublish: boolean }[]
  run: AgentRun | null
}

/** What a pull request's page shows about its reviews by agents. */
export interface PullReviews {
  canAsk: boolean
  /** The latest review. */
  run: AgentRun | null
}

/** A program that is installed. */
export interface AgentOption {
  name: AgentName
  title: string
  isConnected: boolean
  /** To suggest. Others can be named, too. */
  models: string[]
}

export interface ReviewPreview extends Pick<RunPreview, 'agent' | 'agents' | 'agentKind' | 'accounts'> {
  repository: string
  /** The person's account at the code host, which the review carries the name of. */
  account: string
  usualMinutes: number
}

export interface PreviewRepository {
  id: string
  name: string
  /** The default one. */
  branch: string
  isPrivate: boolean
  /** Whether the person can change it at the code host. */
  canWrite: boolean
  canPublish: boolean
  /** Why not. */
  publishProblem: string | null
  /** Null if nobody asked, because nothing is pushed there. */
  protection: Protection | null
}

export interface RunPreview {
  /** Exactly what would be sent, without a note. */
  input: string
  /** What Sprout puts between that and a note. */
  beforeNote: string
  authors: string[]
  /** Everything it could use. With more than one, it opens those it needs. */
  repositories: PreviewRepository[]
  /** Agents may use these here, and this run could not. */
  leftOut: { name: string; why: 'other_account' | 'no_access' | 'empty' }[]
  /** Once it has opened a private one, it can no longer push to public ones. */
  keepsPrivateApart: boolean
  /** The person's account at the code host. */
  account: string
  /** The program that would do it. What is sent depends on it. */
  agent: AgentName
  agents: AgentOption[]
  /** The kind of account, e.g. "Claude Max". */
  agentKind: string | null
  /** Exactly which accounts these are. Sent back with the start, which is refused if they have changed. */
  accounts: { agent: string; connectionId: string }
  /** Another agent reviews its drafts, with the same accounts. Sent back with the start, which agrees to it. */
  reviewsDrafts: boolean
  usualMinutes: number
}

/** What a pull request's page shows about agents. */
export interface PullAgents {
  /** The last run that was about it. Null if no agent opened it, or agents are off. */
  run: AgentRun | null
}

/** A piece of what an agent is sent back with. */
export interface FollowUpPart {
  /** Null for what is always sent. */
  id: string | null
  label: string | null
  author: string | null
  /** By someone the code host does not count as belonging to the repository. */
  isOutsider: boolean
  text: string
}

export interface FollowUpPreview extends Pick<RunPreview, 'beforeNote' | 'account' | 'agent' | 'agents' | 'agentKind' | 'accounts' | 'usualMinutes'> {
  /** That of the last run, if the same program goes on. */
  model: string | null
  repository: string
  branch: string
  protection: Protection
  /** With an empty line between them, exactly what would be sent. */
  parts: FollowUpPart[]
  number: number
  /** What the pull request goes into in the end. */
  baseBranch: string
  /** It is ready for review, and starting makes it a draft again. */
  returnsToDraft: boolean
  /** The issue it is for is still there, so the agent can comment on it. */
  hasIssue: boolean
  /** The name of the code host. */
  host: string
}

export type RunEvent = { sequence: number; at: string } & (
  | { kind: 'message'; text: string }
  | { kind: 'command'; command: string; exitCode: number | null; output: string }
  | { kind: 'files'; repository: string; files: string[]; total: number }
)

/** Branches that were asked for together, which move together or not at all. */
export interface RunPush {
  id: string
  result: 'started' | 'done' | 'refused' | 'failed' | 'unknown'
  reason: string | null
  repository: string
  at: string
  branches: { name: string; commit: string | null; isRewritten: boolean }[]
}

export interface ReadableLog {
  hidden: null
  hasMore: boolean
  /** The run has ended and this is all of it. */
  isOver: boolean
  events: RunEvent[]
  pushes: RunPush[]
  branches: { name: string; pullNumber: number | null; repositoryId: string | null }[]
  /** `at`: when the agent opened it. Null for the one it had from the start. */
  startedFrom: { repository: string; branch: string; commit: string; at: string | null }[]
}

export type RunLog = ReadableLog | { hidden: { reason: 'member' | 'account' | 'no_access'; message: string } }

/** Commits of each branch: where the run had left it, where the push was to move it, and where it is. Null: there is none. */
export interface UnclearPush {
  id: string
  repository: string
  canSettle: boolean
  branches: { name: string; before: string | null; pushed: string | null; now: string | null }[]
}

export interface AgentSettings {
  /** Whose they are. */
  workspaceId: string
  isInstalled: boolean
  enabled: boolean
  allowPrivateToPublic: boolean
  allowWorkflowChanges: boolean
  /** Another agent reviews the drafts of a run once that has finished. */
  reviewDrafts: boolean
  excludedRepositories: {
    id: string
    /** Null while the workspace does not show it. */
    repositoryId: string | null
    name: string
    integration: { id: string; name: string; provider: string }
    excludedBy: string | null
  }[]
  repositories: {
    id: string
    name: string
    private: boolean
    defaultBranch: string | null
    integration: { id: string; name: string; provider: string }
    /** Why agents cannot use it, although nobody keeps them out. */
    problem: string | null
  }[]
}

type Switches = Pick<AgentSettings, 'enabled' | 'allowPrivateToPublic' | 'allowWorkflowChanges' | 'reviewDrafts'>

// ---------------------------------------------------------------------------
// Endpoints

/** Every request names whom the page shows (see `useViewer`), and is refused if that is not who is signed in. */
const as = (viewer: string) => ({ 'X-Sprout-Viewer': viewer })

/** `model` can be empty: the program then chooses. */
type Choice = { agent: AgentName; model: string }

export const agentsApi = {
  forIssue: (issueKey: string, viewer: string) =>
    request<IssueAgents>('GET', `/agents/runs?issueKey=${segment(issueKey)}`, undefined, as(viewer)),
  preview: (input: { issueKey: string; agent?: AgentName }, viewer: string) =>
    request<RunPreview>('POST', '/agents/runs/preview', input, as(viewer)),
  start: ({
    viewer,
    ...input
  }: { viewer: string; issueKey: string; note: string; input: string; requestId: string } & Choice & Pick<RunPreview, 'accounts' | 'reviewsDrafts'>) =>
    request<AgentRun>('POST', '/agents/runs', input, as(viewer)),
  reviewsOf: (pullRequestId: string, viewer: string) =>
    request<PullReviews>('GET', `/agents/reviews?pullRequestId=${segment(pullRequestId)}`, undefined, as(viewer)),
  previewReview: (input: { pullRequestId: string; agent?: AgentName }, viewer: string) =>
    request<ReviewPreview>('POST', '/agents/reviews/preview', input, as(viewer)),
  startReview: ({ viewer, ...input }: { viewer: string; pullRequestId: string; requestId: string } & Choice & Pick<ReviewPreview, 'accounts'>) =>
    request<AgentRun>('POST', '/agents/reviews', input, as(viewer)),
  forPull: (pullRequestId: string, viewer: string) =>
    request<PullAgents>('GET', `/agents/runs/follow-up?pullRequestId=${segment(pullRequestId)}`, undefined, as(viewer)),
  previewFollowUp: (input: { pullRequestId: string; agent?: AgentName }, viewer: string) =>
    request<FollowUpPreview>('POST', '/agents/runs/follow-up/preview', input, as(viewer)),
  sendBack: ({
    viewer,
    ...input
  }: { viewer: string; pullRequestId: string; note: string; leftOut: string[]; input: string; requestId: string } & Choice & Pick<
    FollowUpPreview,
    'accounts' | 'returnsToDraft'
  >) => request<AgentRun>('POST', '/agents/runs/follow-up', input, as(viewer)),
  stop: ({ id, viewer }: { id: string; viewer: string }) => request<AgentRun>('POST', `/agents/runs/${segment(id)}/stop`, {}, as(viewer)),
  run: (id: string, viewer: string) => request<AgentRun>('GET', `/agents/runs/${segment(id)}`, undefined, as(viewer)),
  unclearPush: (id: string, viewer: string) =>
    request<UnclearPush>('GET', `/agents/runs/${segment(id)}/unclear-push`, undefined, as(viewer)),
  settlePush: (id: string, { viewer, ...input }: { viewer: string; id: string; isOurs: boolean; branches: { name: string; commit: string | null }[] }) =>
    request<AgentRun>('POST', `/agents/runs/${segment(id)}/unclear-push`, input, as(viewer)),
  log: (id: string, after: number, viewer: string) =>
    request<RunLog>('GET', `/agents/runs/${segment(id)}/log?after=${after}`, undefined, as(viewer)),
  runProtection: (id: string, viewer: string) =>
    request<{ repositoryId: string; branch: string; protection: Protection }[]>('GET', `/agents/runs/${segment(id)}/protection`, undefined, as(viewer)),
  settings: (viewer: string) => request<AgentSettings>('GET', '/agents/settings', undefined, as(viewer)),
  updateSettings: (changes: Partial<Switches>, viewer: string) => request<AgentSettings>('PATCH', '/agents/settings', changes, as(viewer)),
  exclude: (repositoryId: string, viewer: string) =>
    request<AgentSettings>('POST', '/agents/excluded-repositories', { repositoryId }, as(viewer)),
  letIn: (exclusionId: string, viewer: string) =>
    request<void>('DELETE', `/agents/excluded-repositories/${segment(exclusionId)}`, undefined, as(viewer)),
  /** By repository. */
  protection: (viewer: string) => request<Record<string, Protection>>('GET', '/agents/protection', undefined, as(viewer)),
}

// ---------------------------------------------------------------------------
// Queries

/**
 * Everything read here is kept for one person in one workspace, and never shown to another. See
 * `viewer-change.ts`, which also deletes it once someone else is signed in.
 */
const keyFor = (viewer: string, ...rest: string[]) => ['agents', viewer, ...rest]

export const isActive = ({ state }: Pick<AgentRun, 'state'>) => state === 'queued' || state === 'preparing' || state === 'working'

const LOOK_AGAIN = 2_000
/** After an answer that did not come, so that a code host that is away is not asked all the time. */
const TRY_AGAIN = 10_000

/**
 * How soon to ask about a run again. While the copy of the workspace is live, `lib/sync/stale.ts` does that
 * whenever the run changes.
 */
export const askAgainIn = (run: AgentRun | null | undefined, { status }: Pick<QueryState, 'status'>, isLive: boolean) =>
  run && (status === 'error' || (!isLive && isActive(run))) ? TRY_AGAIN : false

export const issueAgentsQuery = (issueKey: string, viewer: string, isLive = true) =>
  queryOptions({
    queryKey: keyFor(viewer, 'issue', issueKey),
    queryFn: () => agentsApi.forIssue(issueKey, viewer),
    enabled: viewer !== '',
    refetchInterval: ({ state }) => askAgainIn(state.data?.run, state, isLive),
  })

export const pullAgentsQuery = (pullRequestId: string, viewer: string, isLive = true) =>
  queryOptions({
    queryKey: keyFor(viewer, 'pull', pullRequestId),
    queryFn: () => agentsApi.forPull(pullRequestId, viewer),
    enabled: viewer !== '',
    refetchInterval: ({ state }) => askAgainIn(state.data?.run, state, isLive),
  })

export const pullReviewsQuery = (pullRequestId: string, viewer: string, isLive = true) =>
  queryOptions({
    queryKey: keyFor(viewer, 'reviews', pullRequestId),
    queryFn: () => agentsApi.reviewsOf(pullRequestId, viewer),
    enabled: viewer !== '',
    refetchInterval: ({ state }) => askAgainIn(state.data?.run, state, isLive),
  })

export const agentRunQuery = (id: string, viewer: string, isLive = true) =>
  queryOptions({
    queryKey: keyFor(viewer, 'run', id),
    queryFn: () => agentsApi.run(id, viewer),
    enabled: viewer !== '',
    refetchInterval: ({ state }) => askAgainIn(state.data, state, isLive),
  })

/**
 * Adds what is new to what was read before. An answer that says the log is hidden replaces all of it,
 * so nothing stays on the page of someone who may no longer read it.
 */
export async function readRunLog(id: string, known: RunLog | undefined, read: (id: string, after: number) => Promise<RunLog>): Promise<RunLog> {
  let events = known && !known.hidden ? known.events : []
  for (;;) {
    const page = await read(id, events.at(-1)?.sequence ?? 0)
    if (page.hidden) return page
    events = [...events, ...page.events]
    if (!page.hasMore) return { ...page, events }
  }
}

export const runLogQuery = (id: string, viewer: string) =>
  queryOptions({
    queryKey: keyFor(viewer, 'log', id),
    queryFn: ({ client, queryKey }) => readRunLog(id, client.getQueryData<RunLog>(queryKey), (run, after) => agentsApi.log(run, after, viewer)),
    enabled: viewer !== '',
    // Not kept for long after leaving the page: it can quote code.
    gcTime: 60_000,
    refetchInterval: ({ state }) =>
      state.status === 'error' ? TRY_AGAIN : !state.data || state.data.hidden || state.data.isOver ? false : LOOK_AGAIN,
  })

/** `opened`: how many repositories it has, because each new one has rules of its own. */
export const runProtectionQuery = (id: string, opened: number, viewer: string) =>
  queryOptions({ queryKey: keyFor(viewer, 'run-protection', id, String(opened)), queryFn: () => agentsApi.runProtection(id, viewer), staleTime: 5 * 60_000 })
/** Does not change by itself while someone looks at it, because they answer for what they see. */
export const unclearPushQuery = (id: string, viewer: string) =>
  queryOptions({
    queryKey: keyFor(viewer, 'unclear-push', id),
    queryFn: () => agentsApi.unclearPush(id, viewer),
    enabled: viewer !== '',
    staleTime: 0,
    gcTime: 0,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
    retry: false,
  })
export const agentSettingsQuery = (viewer: string) =>
  queryOptions({ queryKey: keyFor(viewer, 'settings'), queryFn: () => agentsApi.settings(viewer), enabled: viewer !== '' })
export const protectionQuery = (viewer: string) =>
  queryOptions({ queryKey: keyFor(viewer, 'protection'), queryFn: () => agentsApi.protection(viewer), enabled: viewer !== '' })

// ---------------------------------------------------------------------------
// Changes

/**
 * What an issue's page shows once this run is known, before it is read again. Another one that still goes on
 * may be the one to show, which only the API decides.
 */
export function withRun(shown: IssueAgents | undefined, run: AgentRun): IssueAgents | undefined {
  if (!shown) return shown
  const { run: before } = shown
  const takesItsPlace = !before || before.id === run.id || (!isActive(before) && before.createdAt < run.createdAt)
  return takesItsPlace ? { ...shown, run } : shown
}

/**
 * A run on an issue's page and on its own are the same one. `viewer` is who changed it: an answer that comes
 * once someone else is signed in is not kept.
 */
export const showRunChange = (queryClient: QueryClient, run: AgentRun, viewer: string) => {
  if (viewerIn(queryClient) !== viewer) return
  queryClient.setQueryData(agentRunQuery(run.id, viewer).queryKey, run)
  if (run.review) {
    if (run.review.pullRequest) void queryClient.invalidateQueries({ queryKey: pullReviewsQuery(run.review.pullRequest.id, viewer).queryKey })
    return
  }
  const { queryKey } = issueAgentsQuery(run.issueKey, viewer)
  queryClient.setQueryData(queryKey, (shown) => withRun(shown, run))
  void queryClient.invalidateQueries({ queryKey })
  void queryClient.invalidateQueries({ queryKey: keyFor(viewer, 'pull') })
}

export function useStartRun() {
  const queryClient = useQueryClient()
  return useMutation({ mutationFn: agentsApi.start, onSuccess: (run, { viewer }) => showRunChange(queryClient, run, viewer) })
}

export function useStartReview() {
  const queryClient = useQueryClient()
  return useMutation({ mutationFn: agentsApi.startReview, onSuccess: (run, { viewer }) => showRunChange(queryClient, run, viewer) })
}

export function useSendBack() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: agentsApi.sendBack,
    onSuccess: (run, { viewer }) => showRunChange(queryClient, run, viewer),
    // Also after a refusal: it can have become a draft before something else went wrong.
    onSettled: (_run, _error, { returnsToDraft }) => {
      if (returnsToDraft) void queryClient.invalidateQueries({ queryKey: ['pull-requests'] })
    },
  })
}

export function useStopRun() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: agentsApi.stop,
    onSuccess: async (run, { viewer }) => {
      // One that was asked for before the stop would show it as still working.
      await queryClient.cancelQueries({ queryKey: agentRunQuery(run.id, viewer).queryKey })
      showRunChange(queryClient, run, viewer)
      void queryClient.invalidateQueries({ queryKey: runLogQuery(run.id, viewer).queryKey })
    },
  })
}

export function useSettlePush(runId: string) {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (input: Parameters<typeof agentsApi.settlePush>[1]) => agentsApi.settlePush(runId, input),
    onSuccess: (run, { viewer }) => {
      showRunChange(queryClient, run, viewer)
      void queryClient.invalidateQueries({ queryKey: runLogQuery(runId, viewer).queryKey })
    },
    // The branches may have moved, or someone else was faster. For another person nothing is read anew: they
    // would be asked about what they have not looked at, on a page that shows someone else.
    onError: (error, { viewer }) => {
      if (error instanceof ApiError && error.code === 'viewer_changed') return
      void queryClient.invalidateQueries({ queryKey: unclearPushQuery(runId, viewer).queryKey })
      void queryClient.invalidateQueries({ queryKey: agentRunQuery(runId, viewer).queryKey })
    },
  })
}

/** For anything an owner changes: what issues show, and which rules have to be read, follows from it. */
function useSettingsMutation<TInput>(change: (input: TInput, viewer: string) => Promise<unknown>) {
  const queryClient = useQueryClient()
  const viewer = useViewer()
  return useMutation({ mutationFn: (input: TInput) => change(input, viewer), onSettled: () => queryClient.invalidateQueries({ queryKey: ['agents'] }) })
}
export const useUpdateAgentSettings = () => useSettingsMutation(agentsApi.updateSettings)
export const useExcludeRepository = () => useSettingsMutation(agentsApi.exclude)
export const useLetAgentsIn = () => useSettingsMutation(agentsApi.letIn)
