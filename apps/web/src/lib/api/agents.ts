/** Agents: working on issues, their runs and logs, and a workspace's settings for them. */
import { type QueryClient, queryOptions, useMutation, useQueryClient } from '@tanstack/react-query'
import type { PullRequestRef } from '@/lib/types'
import { useViewer } from '@/lib/session'
import { ApiError, request } from './client'

const segment = encodeURIComponent

// ---------------------------------------------------------------------------
// Shapes

export type RunState = 'queued' | 'preparing' | 'working' | 'done' | 'failed' | 'stopped' | 'timed_out'
/** Whether a branch only changes through pull requests. `unknown` is no reason to think so. */
export type Protection = 'protected' | 'missing' | 'unknown'

export interface RunPull extends Omit<PullRequestRef, 'repository'> {
  openedAt: string
}

export interface AgentRun {
  id: string
  issueKey: string
  /** Null once it was deleted. */
  issue: { key: string; title: string } | null
  state: RunState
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
  /** False while Sprout does not publish to the code host yet. */
  canPublish: boolean
  /** How long a run may take, unless the operator changed that. */
  usualMinutes: number
  /** Those the workspace shows, with the pull requests that everyone here can see. */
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

export interface RunPreview {
  /** Exactly what would be sent, without a note. */
  input: string
  /** What Sprout puts between that and a note. */
  beforeNote: string
  authors: string[]
  repository: string
  branch: string
  /** The person's account at the code host. */
  account: string
  /** The kind of Claude account, e.g. "Claude Max". */
  claudeKind: string | null
  /** Exactly which accounts these are. Sent back with the start, which is refused if they have changed. */
  accounts: { claude: string; connectionId: string }
  protection: Protection
  canPublish: boolean
  usualMinutes: number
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
  startedFrom: { repository: string; branch: string; commit: string }[]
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

type Switches = Pick<AgentSettings, 'enabled' | 'allowPrivateToPublic' | 'allowWorkflowChanges'>

// ---------------------------------------------------------------------------
// Endpoints

/** Whatever changes something names whom the page showed (see `useViewer`), and is refused if that is not who is signed in. */
const as = (viewer: string) => ({ 'X-Sprout-Viewer': viewer })

export const agentsApi = {
  forIssue: (issueKey: string) => request<IssueAgents>('GET', `/agents/runs?issueKey=${segment(issueKey)}`),
  preview: (input: { issueKey: string; repositoryId: string }, viewer: string) =>
    request<RunPreview>('POST', '/agents/runs/preview', input, as(viewer)),
  start: ({
    viewer,
    ...input
  }: { viewer: string; issueKey: string; repositoryId: string; note: string; input: string; requestId: string } & Pick<RunPreview, 'accounts'>) =>
    request<AgentRun>('POST', '/agents/runs', input, as(viewer)),
  stop: ({ id, viewer }: { id: string; viewer: string }) => request<AgentRun>('POST', `/agents/runs/${segment(id)}/stop`, {}, as(viewer)),
  run: (id: string) => request<AgentRun>('GET', `/agents/runs/${segment(id)}`),
  unclearPush: (id: string) => request<UnclearPush>('GET', `/agents/runs/${segment(id)}/unclear-push`),
  settlePush: (id: string, { viewer, ...input }: { viewer: string; id: string; isOurs: boolean; branches: { name: string; commit: string | null }[] }) =>
    request<AgentRun>('POST', `/agents/runs/${segment(id)}/unclear-push`, input, as(viewer)),
  log: (id: string, after: number) => request<RunLog>('GET', `/agents/runs/${segment(id)}/log?after=${after}`),
  runProtection: (id: string) =>
    request<{ repositoryId: string; branch: string; protection: Protection }[]>('GET', `/agents/runs/${segment(id)}/protection`),
  settings: () => request<AgentSettings>('GET', '/agents/settings'),
  updateSettings: (changes: Partial<Switches>, viewer: string) => request<AgentSettings>('PATCH', '/agents/settings', changes, as(viewer)),
  exclude: (repositoryId: string, viewer: string) =>
    request<AgentSettings>('POST', '/agents/excluded-repositories', { repositoryId }, as(viewer)),
  letIn: (exclusionId: string, viewer: string) =>
    request<void>('DELETE', `/agents/excluded-repositories/${segment(exclusionId)}`, undefined, as(viewer)),
  /** By repository. */
  protection: () => request<Record<string, Protection>>('GET', '/agents/protection'),
}

// ---------------------------------------------------------------------------
// Queries

export const isActive = ({ state }: Pick<AgentRun, 'state'>) => state === 'queued' || state === 'preparing' || state === 'working'

const LOOK_AGAIN = 2_000
/** After an answer that did not come, so that a code host that is away is not asked all the time. */
const TRY_AGAIN = 10_000

export const issueAgentsQuery = (issueKey: string) =>
  queryOptions({
    queryKey: ['agents', 'issue', issueKey],
    queryFn: () => agentsApi.forIssue(issueKey),
    refetchInterval: ({ state }) => (state.data?.run && isActive(state.data.run) ? 5_000 : false),
  })

export const agentRunQuery = (id: string) =>
  queryOptions({
    queryKey: ['agents', 'run', id],
    queryFn: () => agentsApi.run(id),
    refetchInterval: ({ state }) => (!state.data || !isActive(state.data) ? false : state.status === 'error' ? TRY_AGAIN : LOOK_AGAIN),
  })

/**
 * Adds what is new to what was read before. An answer that says the log is hidden replaces all of it,
 * so nothing stays on the page of someone who may no longer read it.
 */
export async function readRunLog(id: string, known: RunLog | undefined, read = agentsApi.log): Promise<RunLog> {
  let events = known && !known.hidden ? known.events : []
  for (;;) {
    const page = await read(id, events.at(-1)?.sequence ?? 0)
    if (page.hidden) return page
    events = [...events, ...page.events]
    if (!page.hasMore) return { ...page, events }
  }
}

export const runLogQuery = (id: string) =>
  queryOptions({
    queryKey: ['agents', 'log', id],
    queryFn: ({ client, queryKey }) => readRunLog(id, client.getQueryData<RunLog>(queryKey)),
    // Not kept for long after leaving the page: it can quote code.
    gcTime: 60_000,
    refetchInterval: ({ state }) =>
      state.status === 'error' ? TRY_AGAIN : !state.data || state.data.hidden || state.data.isOver ? false : LOOK_AGAIN,
  })

export const runProtectionQuery = (id: string) =>
  queryOptions({ queryKey: ['agents', 'run-protection', id], queryFn: () => agentsApi.runProtection(id), staleTime: 5 * 60_000 })
/** Does not change by itself while someone looks at it, because they answer for what they see. */
export const unclearPushQuery = (id: string) =>
  queryOptions({
    queryKey: ['agents', 'unclear-push', id],
    queryFn: () => agentsApi.unclearPush(id),
    staleTime: 0,
    gcTime: 0,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
    retry: false,
  })
export const agentSettingsQuery = queryOptions({ queryKey: ['agents', 'settings'], queryFn: agentsApi.settings })
export const protectionQuery = queryOptions({ queryKey: ['agents', 'protection'], queryFn: agentsApi.protection })

// ---------------------------------------------------------------------------
// Changes

/** A run on an issue's page and on its own are the same one, and starting one moves the issue. */
const showRunChange = (queryClient: QueryClient, run: AgentRun) => {
  queryClient.setQueryData(agentRunQuery(run.id).queryKey, run)
  void queryClient.invalidateQueries({ queryKey: ['agents', 'issue', run.issueKey] })
  void queryClient.invalidateQueries({ queryKey: ['issues', 'detail', run.issueKey] })
  void queryClient.invalidateQueries({ queryKey: ['issues', 'list'] })
}

export function useStartRun() {
  const queryClient = useQueryClient()
  return useMutation({ mutationFn: agentsApi.start, onSuccess: (run) => showRunChange(queryClient, run) })
}

export function useStopRun() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: agentsApi.stop,
    onSuccess: async (run) => {
      // One that was asked for before the stop would show it as still working.
      await queryClient.cancelQueries({ queryKey: agentRunQuery(run.id).queryKey })
      showRunChange(queryClient, run)
      void queryClient.invalidateQueries({ queryKey: runLogQuery(run.id).queryKey })
    },
  })
}

export function useSettlePush(runId: string) {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (input: Parameters<typeof agentsApi.settlePush>[1]) => agentsApi.settlePush(runId, input),
    onSuccess: (run) => {
      showRunChange(queryClient, run)
      void queryClient.invalidateQueries({ queryKey: runLogQuery(runId).queryKey })
    },
    // The branches may have moved, or someone else was faster. For another person nothing is read anew: they
    // would be asked about what they have not looked at, on a page that shows someone else.
    onError: (error) => {
      if (error instanceof ApiError && error.code === 'viewer_changed') return
      void queryClient.invalidateQueries({ queryKey: unclearPushQuery(runId).queryKey })
      void queryClient.invalidateQueries({ queryKey: agentRunQuery(runId).queryKey })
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
