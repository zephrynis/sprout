/** Pull requests: their shapes, the endpoints behind them, and the queries screens use. */
import { queryOptions, useMutation, useQueryClient, type QueryClient, type QueryKey } from '@tanstack/react-query'
import { randomId } from '@/lib/random-id'
import type { IssueRef, PullRequestState } from '@/lib/types'
import { ApiError, request } from './client'

export type ReviewState = 'none' | 'pending' | 'approved' | 'changes_requested'
export type ChecksState = 'none' | 'pending' | 'passing' | 'failing' | 'unknown'

/** Someone's account at the host, which may be nobody in this workspace. */
export interface HostUser {
  id: string
  name: string
}

/** Someone's own account at a code host, by which their pull requests are recognised. */
export interface HostAccount {
  integrationId: string
  accountId: string
}

export interface ShownRepository {
  id: string
  name: string
  url: string | null
  private: boolean
  defaultBranch: string | null
  connectionId: string
  integration: { id: string; name: string; provider: string }
  syncedAt: string | null
  lastEventAt: string | null
  error: string | null
}

export interface PullRequestSummary {
  id: string
  number: number
  title: string
  /** Its page at the host. */
  url: string | null
  state: PullRequestState
  author: HostUser | null
  repository: { id: string; name: string }
  integration: { id: string; name: string; provider: string }
  /** Null until its details have been read. */
  additions: number | null
  deletions: number | null
  /** Without tests, documentation, configuration and generated files. */
  coreAdditions: number | null
  coreDeletions: number | null
  reviewState: ReviewState
  checksState: ChecksState
  autoMerge: boolean
  labels: string[]
  openedAt: string
  updatedAt: string
}

export interface ListedPullRequest extends PullRequestSummary {
  /** Keys of the issues it is about. */
  issues: string[]
}

export interface PullRequest extends PullRequestSummary {
  sourceBranch: string
  targetBranch: string
  headSha: string
  changedFiles: number | null
  reviewers: (HostUser & { state: 'pending' | 'approved' | 'changes_requested' | 'commented' })[]
  mergedAt: string | null
  closedAt: string | null
  syncedAt: string | null
  isMerging: boolean
  /** `closes`: whether merging it moves the issue to Done. */
  issues: (IssueRef & { closes: boolean })[]
}

export interface PullComment {
  id: string
  author: HostUser | null
  isBot: boolean
  /** It came with a review by an agent, in the name of the author. Only on lines of the changes. */
  isByAgent?: boolean
  body: string
  createdAt: string
  editedAt: string | null
  url: string | null
}

export interface PullReview {
  id: string
  author: HostUser | null
  verdict: 'approved' | 'changes_requested' | 'commented'
  body: string
  at: string
  /** Set when an agent wrote it, in the name of the author. `commit` is the one it is about. */
  agent?: { runId: string; verdict: AgentVerdict; commit: string } | null
}

export type AgentVerdict = 'no_issues' | 'changes_needed'

export type Side = 'old' | 'new'

export interface PullThread {
  id: string
  path: string
  line: number | null
  startLine: number | null
  side: Side
  isResolved: boolean
  isOutdated: boolean
  comments: PullComment[]
}

export interface Conversation {
  description: string
  comments: PullComment[]
  reviews: PullReview[]
  threads: PullThread[]
  truncated: boolean
}

export interface Check {
  name: string
  state: 'pending' | 'passing' | 'failing' | 'skipped'
  url: string | null
}

export type FileCategory = 'implementation' | 'tests' | 'documentation' | 'configuration' | 'generated'

export interface ChangedFile {
  path: string
  previousPath: string | null
  status: 'added' | 'modified' | 'removed' | 'renamed'
  additions: number
  deletions: number
  /** Null for a binary file, or one the host will not send. */
  patch: string | null
  category: FileCategory
  /** Changes whenever its diff does. */
  hash: string
  reviewed: boolean
}

export interface ChangedFiles {
  /** The commit these changes belong to. Reviews and merges are about this one. */
  headSha: string
  truncated: boolean
  files: ChangedFile[]
}

/** A walk through the changes that a model wrote. Hostile text can have shaped it. */
export interface Guide {
  summary: string
  /** In the order to read them. */
  steps: { title: string; body: string; files: string[] }[]
  /** Files the model did not see in full. */
  notSeen: string[]
  /** Files that no step names. */
  notMentioned: string[]
  /** The host has more files than it named. */
  truncated: boolean
  /** The commit it was written about. */
  headSha: string
  model: string
  writtenAt: string
  /** The changes are other ones by now. */
  isOutdated: boolean
}

export interface GuidePage {
  /** Why there can be none here. */
  problem: 'not_connected' | 'private' | 'excluded' | 'empty' | null
  guide: Guide | null
  isWriting: boolean
  /** Whether opening the page is reason to have one written. */
  isDue: boolean
  isLimitReached: boolean
  /** Why the last attempt at these changes came to nothing. */
  failure: string | null
}

export type ActionKind =
  | 'comment'
  | 'edit_comment'
  | 'delete_comment'
  | 'review'
  | 'approve'
  | 'request_changes'
  | 'reply'
  | 'resolve'
  | 'request_reviewers'
  | 'merge'
  | 'enable_auto_merge'
  | 'disable_auto_merge'
  | 'update_branch'
  | 'draft'
  | 'ready'
  | 'close'
  | 'reopen'
  | 'edit'
  | 'labels'
  | 'rerun_checks'

export type MergeMethod = 'merge' | 'squash' | 'rebase' | 'queue'

/** An open pull request below this one in a stack, which the host merges along with it. */
export interface StackLayer {
  number: number
  title: string
  url: string | null
  headSha: string
  isDraft: boolean
  /** Why the host would not merge it now. */
  reason: string | null
  /** Something to know that does not stop the host. */
  note: string | null
}

/** `below` goes from the one right below down to the bottom, and all end up in `base`. */
export interface Stack {
  base: string
  below: StackLayer[]
}

export interface Abilities {
  headSha: string
  /** Missing: never possible for this person. A reason: not at the moment. */
  can: Partial<Record<ActionKind, { reason: string | null }>>
  /** What the host only lets people do on its own site. */
  elsewhere: ActionKind[]
  mergeMethods: { method: MergeMethod; title: string; message: string }[]
  /** Null when merging it merges nothing else. */
  stack: Stack | null
  missing: { permissions: string[]; who: 'you' | 'account' | 'administrator' } | null
  multiLine: boolean
}

/** One of someone's own accounts at the host. */
export interface ActingAccount {
  connectionId: string
  name: string
}

export interface Acting {
  problem: 'off' | 'no_account' | 'identity_only' | 'expired' | 'no_access' | null
  account: ActingAccount | null
  accounts: (ActingAccount & { usable: boolean })[]
  abilities: Abilities | null
}

export interface DraftComment {
  path: string
  side: Side
  line: number
  startLine?: number
  body: string
}

export type Action =
  | { kind: 'comment'; body: string }
  | { kind: 'edit_comment'; commentId: string; body: string }
  | { kind: 'delete_comment'; commentId: string }
  | { kind: 'review'; verdict: 'comment' | 'approve' | 'request_changes'; body: string; comments: DraftComment[] }
  | { kind: 'reply'; threadId: string; body: string }
  | { kind: 'resolve'; threadId: string; resolved: boolean }
  | { kind: 'request_reviewers'; add: HostUser[]; remove: HostUser[] }
  | { kind: 'merge' | 'enable_auto_merge'; method: MergeMethod; title?: string; message?: string; stack?: { base: string; below: { number: number; headSha: string }[] } }
  | { kind: 'edit'; title?: string; description?: string }
  | { kind: 'labels'; labels: string[] }
  | { kind: 'disable_auto_merge' | 'update_branch' | 'draft' | 'ready' | 'close' | 'reopen' | 'rerun_checks' }

export interface ActionOutcome {
  actionId: string
  /** `unknown`: the host did not answer, so it may or may not have happened. */
  result: 'done' | 'partial' | 'pending' | 'refused' | 'unknown' | 'started' | 'failed'
  message: string | null
  /** What is there now, which does not say whether this action was the cause. */
  pullRequest: PullRequest
  /** False if that could not be read again, so it may be out of date. */
  isFresh: boolean
}

export interface RecordedAction {
  id: string
  action: string
  result: ActionOutcome['result']
  repository: string
  number: number | null
  pullRequestId: string | null
  headSha: string | null
  account: string
  person: string | null
  createdAt: string
}

/** How a host reports changes to a repository. */
export interface WebhookSetup {
  /** `app`: it does so by itself. `ours`: Sprout makes the secret. `theirs`: the host does. */
  kind: 'app' | 'ours' | 'theirs' | null
  url: string | null
  settingsUrl: string | null
  events: string[]
  hasSecret: boolean
  lastEventAt: string | null
  /** Shown once, right after it was made. */
  newSecret?: string
}

export type PullView = 'review' | 'created' | 'all'

const path = (id: string, part = '') => `/pull-requests/${encodeURIComponent(id)}${part}`

export const pullApi = {
  repositories: () => request<ShownRepository[]>('GET', '/repositories'),
  chooseRepositories: (connectionId: string, repositoryIds: string[]) =>
    request<ShownRepository[]>('PUT', `/connections/${encodeURIComponent(connectionId)}/repositories`, { repositoryIds }),
  syncRepository: (id: string) => request<void>('POST', `/repositories/${encodeURIComponent(id)}/sync`, {}),
  webhook: (id: string) => request<WebhookSetup>('GET', `/repositories/${encodeURIComponent(id)}/webhook`),
  saveWebhook: (id: string, secret?: string) => request<WebhookSetup>('PUT', `/repositories/${encodeURIComponent(id)}/webhook`, { secret }),
  branches: (id: string) =>
    request<{ branches: string[]; defaultBranch: string | null; truncated: boolean; account: ActingAccount }>('GET', `/repositories/${encodeURIComponent(id)}/branches`),
  account: () => request<{ hasAccount: boolean; accounts: HostAccount[] }>('GET', '/pull-requests/account'),
  find: (url: string) => request<{ id: string }>('GET', `/pull-requests/find?url=${encodeURIComponent(url)}`),
  get: (id: string) => request<PullRequest>('GET', path(id)),
  sync: (id: string) => request<PullRequest>('POST', path(id, '/sync'), {}),
  conversation: (id: string) => request<Conversation>('GET', path(id, '/conversation')),
  checks: (id: string) => request<{ state: ChecksState; checks: Check[] }>('GET', path(id, '/checks')),
  files: (id: string) => request<ChangedFiles>('GET', path(id, '/files')),
  guide: (id: string) => request<GuidePage>('GET', path(id, '/guide')),
  writeGuide: (id: string, again: boolean, viewer: string) => request<GuidePage>('POST', path(id, '/guide'), { again }, { 'X-Sprout-Viewer': viewer }),
  fileContents: (id: string, file: string, sha: string) =>
    request<{ contents: string }>('GET', path(id, `/files/contents?path=${encodeURIComponent(file)}&sha=${sha}`)),
  setReviewed: (id: string, mark: { path: string; hash: string; reviewed: boolean }) => request<void>('PUT', path(id, '/reviewed'), mark),
  link: (id: string, issueId: string) => request<PullRequest>('PUT', path(id, `/issues/${encodeURIComponent(issueId)}`)),
  unlink: (id: string, issueId: string) => request<PullRequest>('DELETE', path(id, `/issues/${encodeURIComponent(issueId)}`)),
  abilities: (id: string) => request<Acting>('GET', path(id, '/abilities')),
  choices: (id: string) => request<{ reviewers: HostUser[]; labels: string[] }>('GET', path(id, '/choices')),
  chooseAccount: (id: string, connectionId: string) => request<void>('PUT', path(id, '/account'), { connectionId }),
  act: (id: string, input: { requestId: string; connectionId: string; headSha: string; action: Action }) => request<ActionOutcome>('POST', path(id, '/actions'), input),
  followUp: (id: string, actionId: string) => request<ActionOutcome>('GET', path(id, `/actions/${encodeURIComponent(actionId)}`)),
  open: (input: { requestId: string; connectionId: string; repositoryId: string; title: string; description: string; source: string; target: string; draft: boolean }) =>
    request<{ id: string | null; number: number }>('POST', '/pull-requests', input),
  actions: (scope: 'mine' | 'workspace') => request<RecordedAction[]>('GET', `/pull-requests/actions?scope=${scope}`),
}

// ---------------------------------------------------------------------------
// Queries

const MINUTE = 60_000
/** What a host said is asked for again only when something is known to have changed, or on returning later. */
const live = { staleTime: MINUTE, retry: false } as const

/** The host said no, as opposed to being out of reach. */
const isRefusal = (error: unknown) => error instanceof ApiError && (error.status === 404 || error.code === 'refused')

/**
 * Each part of a page keeps its own refusal, as the error of its query: a token may read the
 * conversation and not the changes, or the other way round. What was refused is only asked for again
 * when someone presses "Try again", which is `refetch`. That works on a disabled query, and nothing else does.
 */
const unlessRefused = ({ state }: { state: { error: Error | null } }) => !isRefusal(state.error)

/**
 * Reads something from the host. If that is refused, what was read before is thrown away rather than
 * hidden, so that nothing can bring it back but the host.
 */
async function readLive<T>(client: QueryClient, queryKey: QueryKey, read: () => Promise<T>): Promise<T> {
  try {
    return await read()
  } catch (error) {
    if (isRefusal(error)) client.getQueryCache().find({ queryKey, exact: true })?.setState({ data: undefined, dataUpdatedAt: 0, status: 'pending' })
    throw error
  }
}

/**
 * The same for what may show that the whole pull request is off limits by now. What was read of its
 * other parts goes too, and those on screen are asked for once more, to answer for themselves. Parts
 * that were refused have nothing left to throw away, so two of them never keep asking for each other.
 */
async function readGuarded<T>(client: QueryClient, queryKey: QueryKey, id: string, read: () => Promise<T>): Promise<T> {
  try {
    return await readLive(client, queryKey, read)
  } catch (error) {
    if (isRefusal(error)) {
      for (const part of ['conversation', 'files', 'checks', 'contents', 'guide']) {
        for (const query of client.getQueryCache().findAll({ queryKey: ['pull-requests', part, id] })) {
          if (query.state.data !== undefined) void client.resetQueries({ queryKey: query.queryKey, exact: true })
        }
      }
    }
    throw error
  }
}

export const shownRepositoriesQuery = queryOptions({ queryKey: ['repositories-shown'], queryFn: pullApi.repositories })
/** Whether Sprout knows an account at a code host as theirs. */
export const hostAccountQuery = queryOptions({
  queryKey: ['pull-requests', 'account'],
  queryFn: pullApi.account,
  // Kept, so that the list still knows what is someone's own when it is opened again, also offline.
  gcTime: Infinity,
})
export const pullRequestQuery = (id: string, isLive = true) =>
  queryOptions({
    queryKey: ['pull-requests', 'detail', id],
    queryFn: () => pullApi.get(id),
    // As long as the copy of the workspace is live, `lib/sync/stale.ts` has it read again when it changes.
    refetchInterval: ({ state }) => (state.data?.isMerging ? 3000 : isLive && state.status !== 'error' ? false : 30_000),
  })
export const conversationQuery = (id: string) =>
  queryOptions({
    queryKey: ['pull-requests', 'conversation', id],
    queryFn: ({ client, queryKey }) => readGuarded(client, queryKey, id, () => pullApi.conversation(id)),
    ...live,
    enabled: unlessRefused,
  })
export const checksQuery = (id: string, headSha: string) =>
  queryOptions({ queryKey: ['pull-requests', 'checks', id, headSha], queryFn: ({ client, queryKey }) => readLive(client, queryKey, () => pullApi.checks(id)), ...live })
export const filesQuery = (id: string) =>
  queryOptions({
    queryKey: ['pull-requests', 'files', id],
    queryFn: ({ client, queryKey }) => readGuarded(client, queryKey, id, () => pullApi.files(id)),
    ...live,
    enabled: unlessRefused,
    // The lines someone is reading must not move under them. The page says when there is something newer.
    staleTime: Infinity,
    refetchOnWindowFocus: false,
  })
export const guideQuery = (id: string) =>
  queryOptions({
    queryKey: ['pull-requests', 'guide', id],
    queryFn: ({ client, queryKey }) => readGuarded(client, queryKey, id, () => pullApi.guide(id)),
    ...live,
    enabled: unlessRefused,
    // Opening the page decides whether one is written, so it always asks how things are.
    staleTime: 0,
    // Also after an answer that did not come, only not as often. After a refusal there is no data left.
    refetchInterval: ({ state }) => (state.data?.isWriting ? (state.status === 'error' ? 10_000 : 2500) : false),
  })
export const abilitiesQuery = (id: string) =>
  queryOptions({ queryKey: ['pull-requests', 'abilities', id], queryFn: () => pullApi.abilities(id), staleTime: 15_000, retry: false })
export const choicesQuery = (id: string) =>
  queryOptions({ queryKey: ['pull-requests', 'choices', id], queryFn: () => pullApi.choices(id), staleTime: 5 * MINUTE, retry: false })
export const branchesQuery = (repositoryId: string) =>
  queryOptions({ queryKey: ['branches', repositoryId], queryFn: () => pullApi.branches(repositoryId), staleTime: 0, retry: false })
export const webhookQuery = (repositoryId: string) =>
  queryOptions({ queryKey: ['repository-webhook', repositoryId], queryFn: () => pullApi.webhook(repositoryId), staleTime: 0 })
export const recordedActionsQuery = (scope: 'mine' | 'workspace') =>
  queryOptions({ queryKey: ['pull-requests', 'actions', scope], queryFn: () => pullApi.actions(scope) })

/** Starts reading what the page of a pull request needs, while its code is still on its way. */
export function preloadPullRequest(queryClient: QueryClient, id: string, { files = false }: { files?: boolean } = {}) {
  void queryClient.prefetchQuery(pullRequestQuery(id))
  if (!wasRefused(queryClient, conversationQuery(id).queryKey)) void queryClient.prefetchQuery(conversationQuery(id))
  void queryClient.prefetchQuery(abilitiesQuery(id))
  if (files) preloadFiles(queryClient, id)
}

/** The changes, for when they are likely to be opened next. */
export function preloadFiles(queryClient: QueryClient, id: string) {
  if (!wasRefused(queryClient, filesQuery(id).queryKey)) void queryClient.prefetchQuery(filesQuery(id))
}

// Fetching ahead does not care whether a query is disabled.
const wasRefused = (queryClient: QueryClient, queryKey: QueryKey) => isRefusal(queryClient.getQueryState(queryKey)?.error)

/** Everything about one pull request that may be different now. */
export function refreshPullRequest(queryClient: QueryClient, id: string, { files = true }: { files?: boolean } = {}) {
  if (files) {
    const { queryKey } = filesQuery(id)
    // Nobody is reading those fetched ahead, so opening them must not start with the old ones.
    for (const query of queryClient.getQueryCache().findAll({ queryKey, type: 'inactive', predicate: unlessRefused })) query.reset()
  }
  const parts = ['detail', 'conversation', 'checks', 'abilities', 'guide', ...(files ? ['files'] : [])]
  return Promise.all(parts.map((part) => queryClient.invalidateQueries({ queryKey: ['pull-requests', part, id] })))
}

/** Asks the host for the present state, then shows it. */
export function useRefreshPullRequest(id: string) {
  const queryClient = useQueryClient()
  return useMutation({ mutationFn: () => pullApi.sync(id), onSettled: () => refreshPullRequest(queryClient, id) })
}

const FOLLOW_EVERY = 2000
const FOLLOW_TIMES = 45

/** Waits for a merge that the host has accepted but not finished. Gives up looking after a while, not on the merge. */
async function follow(id: string, first: ActionOutcome): Promise<ActionOutcome> {
  let outcome = first
  for (let times = 0; outcome.result === 'pending' && times < FOLLOW_TIMES; times++) {
    await new Promise((resolve) => setTimeout(resolve, FOLLOW_EVERY))
    outcome = await pullApi.followUp(id, first.actionId)
  }
  return outcome
}

/**
 * Does something at the host. Each press of a button has an id of its own, so that it is carried
 * out once however often it arrives. After losing the connection to Sprout itself, pressing again
 * sends the same id: if the first one did arrive, Sprout says so instead of doing it twice.
 * `connectionId` is the account that was on screen. Sprout refuses if it would use another by now.
 */
export function useAct(id: string) {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: async ({ action, headSha, connectionId }: { action: Action; headSha: string; connectionId: string }) => {
      // Not the account: switching it must not turn a second press into a second action.
      const same = JSON.stringify([id, headSha, action])
      const requestId = unanswered.get(same) ?? randomId()
      unanswered.set(same, requestId)
      let outcome: ActionOutcome
      try {
        outcome = await pullApi.act(id, { requestId, connectionId, headSha, action })
      } catch (error) {
        if (error instanceof ApiError) unanswered.delete(same)
        throw error
      }
      unanswered.delete(same)
      if (action.kind !== 'merge' || outcome.result !== 'pending') return outcome
      queryClient.setQueryData(pullRequestQuery(id).queryKey, outcome.pullRequest)
      return follow(id, outcome)
    },
    onSuccess: ({ pullRequest }) => queryClient.setQueryData(pullRequestQuery(id).queryKey, pullRequest),
    // What is on screen in the diff stays put unless the code itself may have changed.
    onSettled: (_outcome, _error, { action }) => void refreshPullRequest(queryClient, id, { files: action.kind === 'update_branch' }),
  })
}
const unanswered = new Map<string, string>()

export const useOpenPullRequest = () => useMutation({ mutationFn: pullApi.open })

/**
 * Links a pull request to an issue, or stops that. Lists and the issue's page show it once the copy of the
 * workspace has it. `failure` is for where nothing else would say that it did not work.
 */
export function useLinkIssue(failure?: string) {
  const queryClient = useQueryClient()
  return useMutation({
    meta: { failure },
    mutationFn: ({ pullRequestId, issueId, linked }: { pullRequestId: string; issueId: string; linked: boolean }) =>
      linked ? pullApi.link(pullRequestId, issueId) : pullApi.unlink(pullRequestId, issueId),
    onSuccess: (pullRequest) => queryClient.setQueryData(pullRequestQuery(pullRequest.id).queryKey, pullRequest),
  })
}

/** Has a guide written. With `again` also if there is one, or if the last attempt failed. */
export function useWriteGuide(id: string) {
  const queryClient = useQueryClient()
  const { queryKey } = guideQuery(id)
  return useMutation({
    mutationFn: ({ again, viewer }: { again: boolean; viewer: string }) => pullApi.writeGuide(id, again, viewer),
    onSuccess: async (page) => {
      // One that was asked for before would say that nothing is being written.
      await queryClient.cancelQueries({ queryKey })
      queryClient.setQueryData(queryKey, page)
    },
  })
}

/** Marks a file as reviewed at once, and takes the mark back if it could not be saved. */
export function useSetReviewed(id: string) {
  const queryClient = useQueryClient()
  const key = filesQuery(id).queryKey
  const set = (file: string, reviewed: boolean) =>
    queryClient.setQueryData(key, (data) => data && { ...data, files: data.files.map((one) => (one.path === file ? { ...one, reviewed } : one)) })
  return useMutation({
    mutationFn: ({ file, reviewed }: { file: ChangedFile; reviewed: boolean }) => pullApi.setReviewed(id, { path: file.path, hash: file.hash, reviewed }),
    onMutate: ({ file, reviewed }) => set(file.path, reviewed),
    onError: (_error, { file, reviewed }) => set(file.path, !reviewed),
  })
}

export function useChooseAccount(id: string) {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (connectionId: string) => pullApi.chooseAccount(id, connectionId),
    onSuccess: () => {
      // It counts for the whole repository, so other pages must not start from the account before it.
      queryClient.removeQueries({ queryKey: ['pull-requests', 'abilities'], type: 'inactive' })
      queryClient.removeQueries({ queryKey: ['branches'], type: 'inactive' })
      return queryClient.invalidateQueries({ queryKey: abilitiesQuery(id).queryKey })
    },
  })
}

export function useChooseRepositories() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: ({ connectionId, repositoryIds }: { connectionId: string; repositoryIds: string[] }) => pullApi.chooseRepositories(connectionId, repositoryIds),
    onSuccess: (repositories) => {
      queryClient.setQueryData(shownRepositoriesQuery.queryKey, repositories)
      void queryClient.invalidateQueries({ queryKey: ['repositories'] })
      void queryClient.invalidateQueries({ queryKey: ['pull-requests'] })
    },
  })
}

export function useSyncRepository() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: pullApi.syncRepository,
    // It is read in the background, which takes a few seconds.
    onSuccess: () => void setTimeout(() => void queryClient.invalidateQueries({ queryKey: shownRepositoriesQuery.queryKey }), 5000),
  })
}

export function useSaveWebhook(repositoryId: string) {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (secret?: string) => pullApi.saveWebhook(repositoryId, secret),
    onSuccess: ({ newSecret: _shownOnce, ...setup }) => queryClient.setQueryData(webhookQuery(repositoryId).queryKey, setup),
  })
}
