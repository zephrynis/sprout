/** What is not in the copy and still has to be read again when something in it changes. */
import type { QueryClient, QueryKey } from '@tanstack/react-query'
import type { Session } from '@/lib/api/client'
import type { PullRequest } from '@/lib/api/pull-requests'
import type { Applied } from './copy'
import type { Rows } from './rows'

/** The parts of the queries about agents that follow from the rows of runs and pull requests. */
const ABOUT_RUNS = ['run', 'issue', 'pull', 'reviews']

/**
 * Tells of each query whether its answer may be another one by now. `keyOf` finds the key of an issue that did
 * not change itself.
 */
export function staleAfter({ changed, hasRuns }: Applied, viewer: string, keyOf: (issueId: string) => string | undefined) {
  const issues = new Set<string | undefined>()
  /** Those that merging a pull request about them may now do something else to. */
  const moved = new Set<string | undefined>()
  for (const { id, before, after } of changed.issue as { id: string; before?: Rows['issue']; after?: Rows['issue'] }[]) {
    issues.add(id).add(before?.key).add(after?.key)
    if (before?.status !== after?.status) moved.add(id)
  }
  const pulls = new Set<string>()
  for (const { id, before, after } of changed.pull as { id: string; before?: Rows['pull']; after?: Rows['pull'] }[]) {
    pulls.add(id)
    for (const issueId of [...(before?.issueIds ?? []), ...(after?.issueIds ?? [])]) {
      issues.add(issueId).add(keyOf(issueId))
      moved.add(issueId)
    }
  }
  const teams = changed.team as { before?: Rows['team']; after?: Rows['team'] }[]
  const isAnyMoved = teams.some(({ before, after }) => before?.closeOnMerge !== after?.closeOnMerge)
  const isAboutMoved = (pull: Partial<PullRequest> | undefined) => pull?.issues?.some(({ id }) => isAnyMoved || moved.has(id)) ?? false
  return ([kind, part, id]: QueryKey, data?: unknown): boolean =>
    (kind === 'issues' && part === 'detail' && issues.has(id as string)) ||
    (kind === 'pull-requests' && part === 'detail' && (pulls.has(id as string) || isAboutMoved(data as Partial<PullRequest> | undefined))) ||
    (kind === 'agents' && part === viewer && ABOUT_RUNS.includes(id as string) && (hasRuns || pulls.size > 0))
}

/** Whether whoever is signed in has another role by now than their session says. */
export function hasNewRole({ changed }: Applied, session: Session | null | undefined) {
  const members = changed.member as { id: string; after?: Rows['member'] }[]
  const role = members.find(({ id }) => id === session?.user.id)?.after?.role
  return role !== undefined && role !== session?.role
}

export async function readAgain(client: QueryClient, viewer: string, applied: Applied, keyOf: (issueId: string) => string | undefined) {
  const isStale = staleAfter(applied, viewer, keyOf)
  // A first answer that is on its way can be from before the change, and would be taken for a new one.
  await client.cancelQueries({ predicate: ({ queryKey, state }) => state.data === undefined && isStale(queryKey) })
  await client.invalidateQueries({ predicate: ({ queryKey, state }) => isStale(queryKey, state.data) })
}
