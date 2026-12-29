import type { QueryClient } from '@tanstack/react-query'
import type { Issue } from '@/lib/types'
import type { IssuePatch } from './client'

/** One change to an issue. The object itself tells it apart from other changes to the same issue. */
export interface ListedIssueChange {
  key: string
  patch: IssuePatch
}

interface Pending {
  change: ListedIssueChange
  /** Settles, and never fails, once the change is saved or undone. */
  done: Promise<void>
  finish: () => void
}

interface ChangedIssue {
  /** What the server last had in the fields that are being changed, as far as known here. */
  saved: Partial<Issue>
  /** The changes that are not saved yet, oldest first. */
  pending: Pending[]
}

export const ISSUE_LISTS = { queryKey: ['issues', 'list'] }

/** Shared by everything that changes listed issues, as each row and page has a mutation of its own. */
const changedIssues = new WeakMap<QueryClient, Map<string, ChangedIssue>>()

function changedIn(queryClient: QueryClient) {
  let changed = changedIssues.get(queryClient)
  if (!changed) changedIssues.set(queryClient, (changed = new Map()))
  return changed
}

/** The fields of an issue in a patch. The rest of it is only for the server. */
function fieldsOf({ confirmPublic: _confirmPublic, ...fields }: IssuePatch): Partial<Issue> {
  return fields
}

/** Shows an issue in every loaded list as it was saved, with the changes that are still pending on top. */
function show(queryClient: QueryClient, key: string, { saved, pending }: ChangedIssue) {
  const fields: Partial<Issue> = Object.assign({}, saved, ...pending.map(({ change }) => fieldsOf(change.patch)))
  queryClient.setQueriesData<Issue[]>(ISSUE_LISTS, (issues) =>
    issues?.map((issue) => (issue.key === key ? { ...issue, ...fields } : issue)),
  )
}

/** Shows a change straight away. */
export async function startChange(queryClient: QueryClient, change: ListedIssueChange) {
  const changed = changedIn(queryClient)
  const issue = changed.get(change.key) ?? { saved: {}, pending: [] }
  changed.set(change.key, issue)

  // A field that is already being changed shows something that may never be saved, so what is known of it stays.
  const listed = queryClient
    .getQueriesData<Issue[]>(ISSUE_LISTS)
    .flatMap(([, issues]) => issues ?? [])
    .find(({ key }) => key === change.key)
  if (listed) {
    const fields = Object.keys(fieldsOf(change.patch)) as (keyof Issue)[]
    issue.saved = { ...Object.fromEntries(fields.map((field) => [field, listed[field]])), ...issue.saved }
  }

  let finish = () => {}
  const done = new Promise<void>((resolve) => {
    finish = resolve
  })
  issue.pending.push({ change, done, finish })
  await queryClient.cancelQueries(ISSUE_LISTS)
  show(queryClient, change.key, issue)
}

/** Waits for the change made before this one to the same issue, so that the server gets them in order. */
export async function waitForTurn(queryClient: QueryClient, change: ListedIssueChange) {
  const pending = changedIn(queryClient).get(change.key)?.pending ?? []
  await pending[pending.findIndex((one) => one.change === change) - 1]?.done
}

/** Keeps a change that was saved, or undoes one that was not. Newer changes to the issue stay as they are. */
export function finishChange(queryClient: QueryClient, change: ListedIssueChange, wasSaved: boolean) {
  const changed = changedIn(queryClient)
  const issue = changed.get(change.key)
  const finished = issue?.pending.find((one) => one.change === change)
  if (!issue || !finished) return
  issue.pending = issue.pending.filter((one) => one !== finished)
  if (wasSaved) issue.saved = { ...issue.saved, ...fieldsOf(change.patch) }
  if (issue.pending.length === 0) changed.delete(change.key)
  show(queryClient, change.key, issue)
  finished.finish()
}

/** Whether any listed issue has a change that is not saved yet. Lists read now would not have it. */
export const hasPendingChanges = (queryClient: QueryClient) => changedIn(queryClient).size > 0
