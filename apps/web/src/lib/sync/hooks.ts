/** What pages use. See `index.ts`. */
import { useMutation, useQuery } from '@tanstack/react-query'
import { useMemo, useSyncExternalStore } from 'react'
import { ApiError, type CommentBody, ConnectionError, type Doc, type DocDraft, type DocPatch, type IssueDraft, type IssuePatch, type ProjectInput, type TeamChanges } from '@/lib/api/client'
import { type ListedPullRequest, hostAccountQuery } from '@/lib/api/pull-requests'
import { docQuery, issueQuery } from '@/lib/api/queries'
import { queryClient } from '@/lib/query-client'
import { useSession } from '@/lib/session'
import type { Issue, WorkspaceStatus } from '@/lib/types'
import { sync } from './browser'
import type { SyncChanges } from './changes'
import { withDetail } from './detail'
import type { SyncStatus } from './engine'
import type { Running } from './follow'
import type { IssueFilter, PullFilter, SyncedDoc, SyncedIssue } from './views'

// ---------------------------------------------------------------------------
// Reading

const OFFLINE = new ConnectionError('You are offline, and this has not been read before.')
/** Why there is no answer to an ordinary query. Offline it only waits, without saying so. */
const failureOf = ({ data, error, fetchStatus }: { data: unknown; error: Error | null; fetchStatus: string }) =>
  data !== undefined ? null : (error ?? (fetchStatus === 'paused' ? OFFLINE : null))

/** Undefined as long as there is no copy. `read` has to answer with the same object until something in it changes. */
function useCopy<T>(read: (running: Running) => T): T | undefined {
  const snapshot = () => {
    const running = sync.running()
    return running?.copy.position() ? read(running) : undefined
  }
  return useSyncExternalStore(sync.subscribe, snapshot, snapshot)
}

const readViewer = () => sync.running()?.viewer ?? ''
/** Whose copy hooks answer from, and of which workspace. Empty if there is none. It changes together with what they answer. */
export const useCopyViewer = () => useSyncExternalStore(sync.subscribe, readViewer, readViewer)

const LOADING: SyncStatus = { state: 'loading', error: null, isLive: false }
const readStatus = () => sync.running()?.engine.status() ?? LOADING
const retry = () => sync.running()?.engine.retry()

/** How the copy is doing. Hooks that read from it answer with undefined until its state is `ready`. */
export function useSyncStatus(): SyncStatus & { retry: () => void } {
  const status = useSyncExternalStore(sync.subscribe, readStatus, readStatus)
  return useMemo(() => ({ ...status, retry }), [status])
}

/** Issues, oldest first: all of them, or those of a team, a project or a parent. Without descriptions and timelines. */
export const useIssues = (filter?: IssueFilter) => useCopy(({ views }) => views.issues(filter))

/** Null if there is none, which a copy from earlier cannot know. */
const useOne = <T>(read: (running: Running) => T | null) => useCopy((running) => read(running) ?? (running.engine.isBehind() ? undefined : null))

/**
 * One issue, with its sub-issues and pull requests, but no description or timeline. Null if there is none, and
 * undefined until that is certain. The key of a new issue is a guess until it has been created, so a page that
 * can show one goes by its id.
 */
export const useIssue = (keyOrId: string) => useOne(({ views }) => views.issue(keyOrId))

/** An issue as it is at this moment, or null. The copy has no descriptions, so that is only read if asked for. */
export async function readIssue(id: string, { withDescription = false } = {}): Promise<Issue | null> {
  const running = sync.running()
  const issue = running?.views.issue(id)
  if (!running || !issue) return null
  if (!withDescription) return issue
  const unsaved = running.copy.textOf(id)?.description
  return { ...issue, description: unsaved ?? (await queryClient.fetchQuery({ ...issueQuery(issue.key), staleTime: 0 })).description }
}

export interface IssueDetail {
  /** As `useIssue` answers it, with what else was read. */
  issue: SyncedIssue | null | undefined
  /** Whether its description and timeline are there. Everything else is, as soon as the issue is. */
  isRead: boolean
  /** Why something is missing that could not be read. */
  error: Error | null
  retry: () => void
}

/**
 * An issue for its own page. The description, the timeline and old pull requests are read from the API, and again
 * when the issue changes. A new description and new comments show before they are saved.
 */
export function useIssueDetail(keyOrId: string): IssueDetail {
  const me = useSession()?.user.name ?? 'You'
  const status = useSyncStatus()
  const issue = useIssue(keyOrId)
  const id = issue?.id ?? ''
  const written = useCopy(({ copy }) => copy.textOf(id))
  const isNew = useCopy(({ copy }) => copy.isBeingCreated(id)) ?? false
  const query = useQuery({ ...issueQuery(issue?.key ?? ''), enabled: issue ? !isNew : false })
  const { data, refetch } = query
  const error = isNew ? null : failureOf(query)
  // Its guessed key can be that of another one.
  const read = !isNew && data?.id === id ? data : undefined
  const shown = useMemo(
    () => issue && withDetail(issue, read, written, { me, isNew, isCopied: (pullId) => sync.running()?.copy.get('pull', pullId) !== undefined }),
    [issue, read, written, me, isNew],
  )
  const isRead = isNew || read !== undefined
  return useMemo(
    () => (issue ? { issue: shown, isRead, error, retry: () => void refetch() } : { issue: shown, isRead, error: issue === null ? null : status.error, retry }),
    [issue, shown, isRead, error, refetch, status.error],
  )
}

/** Every team, oldest first. */
export const useTeams = () => useCopy(({ views }) => views.teams())
/** One team, by the key in its address, in capitals or not. Null if there is none, and undefined until that is certain. */
export const useTeam = (key: string) => useOne(({ views }) => views.teams().find((team) => team.key === key.toUpperCase()) ?? null)
/** Everyone in the workspace, by name. */
export const useMembers = () => useCopy(({ views }) => views.members())
/** Everyone in a team, by name. */
export const useTeamMembers = (teamId: string) => useCopy(({ views }) => views.teamMembers(teamId))
/** The statuses that issues can have, in order. */
export const useStatuses = () => useCopy(({ views }) => views.statuses())
/** Every label, by name. */
export const useLabels = () => useCopy(({ views }) => views.labels())
/** Projects by name, with their progress. For a team: those that belong to it, counting only its own issues. */
export const useProjects = (teamId?: string) => useCopy(({ views }) => views.projects(teamId))
/** One project. Null if there is none, and undefined until that is certain. */
export const useProject = (id: string) => useOne(({ views }) => views.project(id))
/** The documents of a team, the one that changed last first. Without their text. */
export const useDocs = (teamId: string) => useCopy(({ views }) => views.docs(teamId))

export interface DocDetail {
  /** Null if there is none, and undefined until that is certain. */
  doc: SyncedDoc | null | undefined
  /** Its text and the revision that is of, once they are read. */
  text: Pick<Doc, 'content' | 'revision'> | undefined
  /** Why something is missing that could not be read. */
  error: Error | null
  retry: () => void
}

/** A document for its own page. Its text is read from the API, and again when the document changes. */
export function useDocDetail(id: string): DocDetail {
  const status = useSyncStatus()
  const doc = useOne(({ views }) => views.doc(id))
  const query = useQuery({ ...docQuery(id), enabled: Boolean(doc) })
  return doc
    ? { doc, text: query.data, error: failureOf(query), retry: () => void query.refetch() }
    : { doc, text: undefined, error: doc === null ? null : status.error, retry }
}

/** The repositories whose pull requests the workspace shows, by name. */
export const useRepositories = () => useCopy(({ views }) => views.repositories())

/** Someone's own accounts at code hosts, which are not part of the copy. */
function useHostAccounts() {
  const query = useQuery(hostAccountQuery)
  return { accounts: query.data?.accounts, error: failureOf(query), refetch: query.refetch }
}

export interface PullRequests {
  /** Undefined while the copy is loading, or for `review` and `created` as long as the person's accounts are unknown. */
  pullRequests: ListedPullRequest[] | undefined
  /** Whether older ones may be missing. Only finished ones ever are. */
  truncated: boolean
  /** Whether Sprout knows an account at a code host as this person's. Undefined until that is known. */
  hasAccount: boolean | undefined
  /** Why the person's accounts could not be read. */
  error: Error | null
  retry: () => void
}

/** Pull requests in any of these states, last changed first: all, or those someone opened or is to review. */
export function usePullRequests({ view, states }: PullFilter): PullRequests {
  const { accounts, error, refetch } = useHostAccounts()
  const shown = useCopy(({ views }) => (view === 'all' || accounts ? views.pullRequests({ view, states }, view === 'all' ? [] : accounts!) : undefined))
  const hasAccount = accounts && accounts.length > 0
  return useMemo(
    () => ({
      pullRequests: shown?.pullRequests,
      truncated: shown?.truncated ?? false,
      hasAccount,
      error,
      retry: () => void refetch(),
    }),
    [shown, hasAccount, error, refetch],
  )
}

/** One pull request, as lists show it. Undefined if the copy does not have it, as with old ones. */
export const usePullRequest = (id: string) => useCopy(({ views }) => views.pullRequest(id))

const TICK = 30_000
let now = Date.now()
/** Times such as "12m" grow old by themselves. */
function subscribeToTime(listener: () => void) {
  now = Date.now()
  const timer = window.setInterval(() => {
    if (Date.now() - now >= TICK / 2) now = Date.now()
    listener()
  }, TICK)
  return () => window.clearInterval(timer)
}
const readTime = () => now

/** The inbox, newest first. */
export function useNotifications() {
  const time = useSyncExternalStore(subscribeToTime, readTime, readTime)
  return useCopy(({ views }) => views.notifications(time))
}

// ---------------------------------------------------------------------------
// Changing

/**
 * A change that is made at once or not at all: nothing waits for the connection to come back. `failure` is shown
 * over the page if it fails. Hooks that pass one take `isSilent` for where the caller shows failures itself.
 */
function useChange<TInput, TResult>(change: (changes: SyncChanges, input: TInput) => Promise<TResult>, failure?: string | false) {
  return useMutation({
    meta: { failure: failure || undefined },
    mutationFn: async (input: TInput) => {
      const running = sync.running()
      if (!running) throw new Error('Nobody is signed in.')
      return change(running.changes, input)
    },
  })
}

/**
 * Creates an issue, which every list shows at once with a key that is a guess. To open it before it is saved,
 * pass an `id` from `newIssueId` and go by that. Answers with the issue and its real key.
 */
export const useCreateIssue = () => useChange((changes, draft: IssueDraft & { id: string }) => changes.createIssue(draft))

const ISSUE_FAILURE = 'The issue could not be saved, so it is back as it was. Try again.'

/**
 * Changes an issue, given its id or key. Moving it into a public project is refused with the code
 * `confirm_public`, unless `confirmPublic` says that the person was asked.
 */
export const useUpdateIssue = (keyOrId: string, { isSilent = false } = {}) =>
  useChange((changes, patch: IssuePatch) => changes.updateIssue(keyOrId, patch), !isSilent && ISSUE_FAILURE)

/** The same for lists, where any issue can be changed. */
export const useUpdateListedIssue = ({ isSilent = false } = {}) =>
  useChange((changes, { id, patch }: { id: string; patch: IssuePatch }) => changes.updateIssue(id, patch), !isSilent && ISSUE_FAILURE)

/** Deletes an issue, given its id or key. Hooks that show it answer with null from then on. */
export const useDeleteIssue = (keyOrId: string) => useChange((changes, _input: void) => changes.deleteIssue(keyOrId))

/** Adds a comment, or a reply when `parentId` is set. `useIssueDetail` shows it at once. */
export const useAddComment = (keyOrId: string) =>
  useChange((changes, comment: CommentBody) => changes.addComment(keyOrId, comment), 'Your comment could not be sent. Try again.')

/** Creates a project. Its id is another one once it is saved; the one it had before goes on working on this page. */
export const useCreateProject = () => useChange((changes, input: ProjectInput) => changes.createProject(input))
export const useUpdateProject = (id: string) =>
  useChange((changes, input: Partial<ProjectInput>) => changes.updateProject(id, input), 'The project could not be saved. Try again.')
/** Shows a project to anyone on the internet, or stops that. */
export const useSetProjectPublic = (id: string) => useChange((changes, isPublic: boolean) => changes.setProjectPublic(id, isPublic))

export const useCreateDoc = () => useChange((changes, draft: DocDraft) => changes.createDoc(draft))
/** Changes the title or the text of a document. The new text is where pages read it once this is done. */
export const useUpdateDoc = (id: string) =>
  useChange(async (changes, input: DocPatch) => {
    const { queryKey } = docQuery(id)
    try {
      const doc = await changes.updateDoc(id, input)
      // What is on its way may be from before this, or already have what someone else saved after it.
      const wasReading = queryClient.isFetching({ queryKey }) > 0
      await queryClient.cancelQueries({ queryKey })
      queryClient.setQueryData(queryKey, (known) => (known && known.revision > doc.revision ? known : doc))
      if (wasReading) void queryClient.invalidateQueries({ queryKey })
      return doc
    } catch (error) {
      // Whoever is writing then sees that there is a newer version, and can decide.
      if (error instanceof ApiError && error.code === 'doc_changed') await queryClient.invalidateQueries({ queryKey })
      throw error
    }
  }, 'The document could not be saved. Try again.')
export const useDeleteDoc = (id: string) => useChange((changes, _input: void) => changes.deleteDoc(id))

export const useCreateTeam = () => useChange((changes, team: { name: string; key: string }) => changes.createTeam(team))
export const useJoinTeam = () => useChange((changes, id: string) => changes.joinTeam(id), 'You could not be added to that team. Try again.')
export const useLeaveTeam = () => useChange((changes, id: string) => changes.leaveTeam(id), 'You could not be removed from that team. Try again.')
export const useUpdateTeam = (id: string) => useChange((changes, input: TeamChanges) => changes.updateTeam(id, input))
/** Puts someone in a team, or takes them out. */
export const useSetTeamMember = (id: string) =>
  useChange(
    (changes, input: { userId: string; isMember: boolean }) => changes.setTeamMember(id, input),
    'The members of this team could not be changed. Try again.',
  )
export const useRemoveMember = () => useChange((changes, id: string) => changes.removeMember(id))
export const useCreateLabel = () => useChange((changes, name: string) => changes.createLabel(name))

export const useCreateStatus = () =>
  useChange((changes, input: Pick<WorkspaceStatus, 'name' | 'category'>) => changes.createStatus(input), 'The status could not be added. Try again.')
export const useRenameStatus = () =>
  useChange((changes, input: Pick<WorkspaceStatus, 'id' | 'name'>) => changes.renameStatus(input), 'The status could not be renamed. Try again.')
/** Moves a status to a place in a category, counted from 0. */
export const useMoveStatus = () =>
  useChange((changes, input: Omit<WorkspaceStatus, 'name'>) => changes.moveStatus(input), 'The status could not be moved. Try again.')
/** Deletes a status. Its issues get the first other one of the category. */
export const useDeleteStatus = () => useChange((changes, id: string) => changes.deleteStatus(id))

const INBOX_FAILURE = 'Your inbox could not be changed, so it is back as it was. Try again.'
export const useSetNotificationRead = ({ isSilent = false } = {}) =>
  useChange((changes, input: { id: string; read: boolean }) => changes.setNotificationRead(input), !isSilent && INBOX_FAILURE)
export const useMarkAllNotificationsRead = () => useChange((changes, _input: void) => changes.markAllNotificationsRead(), INBOX_FAILURE)
export const useDeleteNotification = () => useChange((changes, id: string) => changes.deleteNotification(id), INBOX_FAILURE)
/** Deletes every notification, or only those that were read. */
export const useDeleteNotifications = () => useChange((changes, scope: 'all' | 'read') => changes.deleteNotifications(scope), INBOX_FAILURE)
