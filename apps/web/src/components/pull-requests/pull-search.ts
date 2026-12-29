/** Finding pull requests and what belongs to them in the copy of the workspace. */
import type { ListedPullRequest } from '@/lib/api/pull-requests'
import type { SyncedIssue } from '@/lib/sync'
import type { IssueRef } from '@/lib/types'

export const isAddress = (text: string) => /^https?:\/\/\S+$/.test(text.trim())

/** The one with this address at the code host, or with a page there that has it. The same as the API's `findByUrl`. */
export function findByAddress(pulls: ListedPullRequest[], address: string) {
  if (!URL.canParse(address)) return undefined
  const { origin, pathname } = new URL(address)
  const plain = `${origin}${pathname}`.replace(/\/+$/, '')
  return pulls.find(({ url }) => url !== null && (plain === url || plain.startsWith(`${url}/`)))
}

/** Those with what was typed, one of the repositories and one of the labels. Nothing chosen means any. */
export function narrow(pulls: ListedPullRequest[], { search, repositoryIds, labels }: { search: string; repositoryIds: string[]; labels: string[] }) {
  const needle = search.trim().toLowerCase()
  return pulls.filter(
    (pull) =>
      (repositoryIds.length === 0 || repositoryIds.includes(pull.repository.id)) &&
      (labels.length === 0 || pull.labels.some((label) => labels.includes(label))) &&
      (!needle ||
        `${pull.title} #${pull.number} ${pull.repository.name} ${pull.author?.name ?? ''} ${pull.issues.join(' ')}`.toLowerCase().includes(needle)),
  )
}

/** The issues of a pull request as they are now. It is not read again when only they change. */
export function asCopied(linked: IssueRef[], issues: SyncedIssue[] | undefined): IssueRef[] {
  if (!issues || linked.length === 0) return linked
  return linked.map((issue) => issues.find(({ id }) => id === issue.id) ?? issue)
}
