/**
 * What every code host can tell Sprout about pull requests, in one shape. GitLab calls them merge
 * requests; here they are pull requests everywhere.
 *
 * Text that people wrote (titles, descriptions, comments, file names) is passed on as it came. It
 * is untrusted: the web app shows it as text or as Markdown without HTML.
 */
import type { ProviderClient } from './client.ts'
import type { Method, RepositoryList } from './registry.ts'

/** A repository as the host knows it. The id stays the same when it is renamed. */
export interface RepoRef {
  hostId: string
  name: string
}

/** Someone's account at the host. Not a Sprout user. */
export interface HostUser {
  id: string
  name: string
}

export type PullState = 'draft' | 'open' | 'merged' | 'closed'
export type ReviewState = 'none' | 'pending' | 'approved' | 'changes_requested'
export type ChecksState = 'none' | 'pending' | 'passing' | 'failing' | 'unknown'

/** `pending`: asked, and has not answered since. */
export interface Reviewer extends HostUser {
  state: 'pending' | 'approved' | 'changes_requested' | 'commented'
}

/** What a list of pull requests says about each. */
export interface PullSummary {
  number: number
  title: string
  /** Null if the host gave an address outside its own site. */
  url: string | null
  state: PullState
  author: HostUser | null
  sourceBranch: string
  targetBranch: string
  headSha: string
  labels: string[]
  openedAt: Date
  updatedAt: Date
  mergedAt: Date | null
  closedAt: Date | null
}

export interface Review {
  id: string
  author: HostUser | null
  verdict: 'approved' | 'changes_requested' | 'commented'
  body: string
  at: Date
}

export interface PullDetail extends PullSummary {
  /** GitHub's GraphQL id. */
  nodeId: string | null
  description: string
  /** Null where the host does not say. */
  additions: number | null
  deletions: number | null
  changedFiles: number | null
  reviewers: Reviewer[]
  reviewState: ReviewState
  reviews: Review[]
  autoMerge: boolean
  /** Who merged or closed it, if the host says. */
  endedBy: HostUser | null
}

export interface Check {
  name: string
  state: 'pending' | 'passing' | 'failing' | 'skipped'
  url: string | null
}

export interface Checks {
  state: ChecksState
  checks: Check[]
}

export interface Comment {
  /** Only means something to the provider that made it. */
  id: string
  author: HostUser | null
  isBot: boolean
  body: string
  createdAt: Date
  editedAt: Date | null
  url: string | null
}

export type Side = 'old' | 'new'

/** A conversation about some lines. */
export interface Thread {
  id: string
  path: string
  /** The last line it is about, as the diff is now. Null when those lines have changed since. */
  line: number | null
  /** Set when it is about several lines. */
  startLine: number | null
  side: Side
  isResolved: boolean
  isOutdated: boolean
  comments: Comment[]
}

export interface Conversation {
  description: string
  comments: Comment[]
  reviews: Review[]
  threads: Thread[]
  /** True when there is more than Sprout shows. */
  truncated: boolean
}

export interface ChangedFile {
  path: string
  /** Set when it was renamed. */
  previousPath: string | null
  status: 'added' | 'modified' | 'removed' | 'renamed'
  additions: number
  deletions: number
  /** The changes, from the first `@@` line on. Null for a binary file, or one the host will not send. */
  patch: string | null
}

export interface ChangedFiles {
  files: ChangedFile[]
  truncated: boolean
}

export interface ChangedPulls {
  /** Null when nothing has changed since `etag`. */
  pulls: PullSummary[] | null
  etag: string | null
}

export interface CodeHost {
  listRepositories(client: ProviderClient, method: Method): Promise<RepositoryList>

  // --- Reading. Any client will do. ---------------------------------------------------------

  /** The repository's present name and default branch. Throws a 404 if it has been replaced by another. */
  repository(client: ProviderClient, repo: RepoRef): Promise<{ name: string; url: string | null; private: boolean; defaultBranch: string | null }>
  /** Pull requests changed since a moment, newest change first, at most `limit`. */
  changedPullRequests(client: ProviderClient, repo: RepoRef, options: { since: Date; limit: number; etag?: string | null; openOnly?: boolean }): Promise<ChangedPulls>
  pullRequest(client: ProviderClient, repo: RepoRef, number: number): Promise<PullDetail>
  /** The commit it is at now. */
  headSha(client: ProviderClient, repo: RepoRef, number: number): Promise<string>
  checks(client: ProviderClient, repo: RepoRef, headSha: string, number: number): Promise<Checks>
  conversation(client: ProviderClient, repo: RepoRef, number: number): Promise<Conversation>
  files(client: ProviderClient, repo: RepoRef, number: number): Promise<ChangedFiles>
  /** A whole file, for showing more around a change. Null when there is no such file. */
  fileContents(client: ProviderClient, repo: RepoRef, path: string, sha: string): Promise<string | null>
}

/** Any change request wins; reviewers who only commented have not decided. */
export function reviewStateOf(verdicts: ('approved' | 'changes_requested' | 'commented')[], isWaiting: boolean): ReviewState {
  if (verdicts.includes('changes_requested')) return 'changes_requested'
  if (verdicts.includes('approved')) return 'approved'
  return isWaiting ? 'pending' : 'none'
}

/**
 * Puts requested reviewers and given reviews together. A later review by the same person replaces
 * the earlier one, except that a comment does not take back a verdict.
 */
export function reviewersOf(requested: HostUser[], reviews: Review[], author: HostUser | null) {
  const verdicts = new Map<string, Reviewer>()
  for (const review of [...reviews].sort((a, b) => a.at.getTime() - b.at.getTime())) {
    if (!review.author || review.author.id === author?.id) continue
    const before = verdicts.get(review.author.id)
    if (review.verdict === 'commented' && before && before.state !== 'commented') continue
    verdicts.set(review.author.id, { ...review.author, state: review.verdict })
  }
  const states = [...verdicts.values()].map(({ state }) => state as Exclude<Reviewer['state'], 'pending'>)
  for (const person of requested) verdicts.set(person.id, { ...person, state: 'pending' })
  return { reviewers: [...verdicts.values()], reviewState: reviewStateOf(states, requested.length > 0) }
}

/** Any failure is failing; otherwise anything unfinished is pending. */
export function checksStateOf(checks: Pick<Check, 'state'>[]): ChecksState {
  if (checks.some(({ state }) => state === 'failing')) return 'failing'
  if (checks.some(({ state }) => state === 'pending')) return 'pending'
  return checks.length > 0 ? 'passing' : 'none'
}

export const dateOrNull = (value: string | null | undefined) => {
  const date = value ? new Date(value) : null
  // Forgejo sends the year 0 for "never".
  return date && date.getUTCFullYear() > 1970 ? date : null
}

/** Splits a repository's whole diff, as `git diff` writes it, into files. */
export function splitDiff(diff: string): ChangedFile[] {
  const files: ChangedFile[] = []
  // A line inside a change always starts with a space, + or -, so this only matches between files.
  for (const part of diff.split(/^(?=diff --git )/m)) {
    if (!part.startsWith('diff --git ')) continue
    const start = part.search(/^@@ /m)
    const head = start === -1 ? part : part.slice(0, start)
    const field = (name: string) => {
      const [, value] = new RegExp(`^${name} (.+)$`, 'm').exec(head) ?? []
      return value === undefined ? undefined : unquote(value.replace(/\t$/, ''))
    }
    const named = (name: string) => {
      const value = field(name)
      return value === undefined || value === '/dev/null' ? undefined : value.replace(/^[ab]\//, '')
    }
    const from = field('rename from') ?? named('---')
    const to = field('rename to') ?? named('\\+\\+\\+')
    const path = to ?? from ?? unquote(/^diff --git (?:"?a\/.+"?) ("?b\/.+)$/m.exec(head)?.[1] ?? '').replace(/^b\//, '')
    if (!path) continue
    const patch = start === -1 ? null : part.slice(start).replace(/\n$/, '')
    const lines = patch?.split('\n') ?? []
    files.push({
      path,
      previousPath: field('rename from') ? from! : null,
      status: /^new file mode/m.test(head) ? 'added' : /^deleted file mode/m.test(head) ? 'removed' : field('rename from') ? 'renamed' : 'modified',
      additions: lines.filter((line) => line.startsWith('+')).length,
      deletions: lines.filter((line) => line.startsWith('-')).length,
      patch,
    })
  }
  return files
}

/** Git writes names with unusual characters in quotes, with each byte as an octal escape. */
function unquote(name: string) {
  if (!/^".*"$/.test(name)) return name
  const bytes: number[] = []
  const inner = name.slice(1, -1)
  for (let at = 0; at < inner.length; at++) {
    if (inner[at] !== '\\') {
      bytes.push(...Buffer.from(inner[at]))
      continue
    }
    const [octal] = /^[0-7]{3}/.exec(inner.slice(at + 1)) ?? []
    if (octal) bytes.push(parseInt(octal, 8))
    else bytes.push(...Buffer.from({ n: '\n', t: '\t', r: '\r' }[inner[at + 1]] ?? inner[at + 1]))
    at += octal ? 3 : 1
  }
  return Buffer.from(bytes).toString('utf8')
}
