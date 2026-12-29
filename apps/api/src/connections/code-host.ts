/**
 * What every code host can tell Sprout about pull requests, in one shape. GitLab calls them merge
 * requests; here they are pull requests everywhere.
 *
 * Text that people wrote (titles, descriptions, comments, file names) is passed on as it came. It
 * is untrusted: the web app shows it as text or as Markdown without HTML.
 */
import type { ActorClient } from './actor.ts'
import type { ProviderClient } from './client.ts'
import type { PublishingHost } from './providers/github-publishing.ts'
import type { ReviewingHost } from './providers/github-reviewing.ts'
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
  /** See `Comment`. */
  isOutsider?: boolean
}

export interface PullDetail extends PullSummary {
  /** Where merging it leads if it is part of a stack. Its target is then the branch of the one below it. */
  stackBase?: string
  /** See `PullVersion`. */
  baseSha: string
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
  /** The review it came with, by the id that has in `Conversation.reviews`. Only where the host says. */
  reviewId?: string | null
  body: string
  createdAt: Date
  editedAt: Date | null
  url: string | null
  /** The host says that this person does not belong to the repository. Missing where it does not say. */
  isOutsider?: boolean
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
  /** How many answers it was put together from. Several may each be about something else. */
  pages: number
}

/** What the changes of a pull request depend on, to tell whether they were all read from the same state. */
export interface PullVersion {
  headSha: string
  targetBranch: string
  /** Where the host compares from. Null if that is not known. */
  baseSha: string | null
  /** Also changes when commits are pushed and taken back again. */
  updatedAt: Date
}

/** Whether nothing happened between two looks that could have changed what was read in between. */
export const isSameVersion = (before: PullVersion, after: PullVersion, { pages }: Pick<ChangedFiles, 'pages'>) =>
  before.headSha === after.headSha &&
  before.targetBranch === after.targetBranch &&
  before.updatedAt.getTime() === after.updatedAt.getTime() &&
  // The target moving on may change the comparison without anything else to show for it. One answer is
  // still right in itself, but several could be a mixture.
  (pages <= 1 || (before.baseSha !== null && before.baseSha === after.baseSha))

export interface ChangedPulls {
  /** Null when nothing has changed since `etag`. */
  pulls: PullSummary[] | null
  etag: string | null
}

/** Reading. Any client will do. */
export interface ReadingHost {
  /** The repository's present name and default branch. Throws a 404 if it has been replaced by another. */
  repository(client: ProviderClient, repo: RepoRef): Promise<{ name: string; url: string | null; private: boolean; defaultBranch: string | null }>
  /** Pull requests changed since a moment, newest change first, at most `limit`. */
  changedPullRequests(client: ProviderClient, repo: RepoRef, options: { since: Date; limit: number; etag?: string | null; openOnly?: boolean }): Promise<ChangedPulls>
  pullRequest(client: ProviderClient, repo: RepoRef, number: number): Promise<PullDetail>
  /** The commit it is at now, and what else its changes depend on. The quickest way to ask whether it can be read. */
  version(client: ProviderClient, repo: RepoRef, number: number): Promise<PullVersion>
  checks(client: ProviderClient, repo: RepoRef, headSha: string, number: number): Promise<Checks>
  conversation(client: ProviderClient, repo: RepoRef, number: number): Promise<Conversation>
  /** `expected`: about how many there are, if known, so that long lists can be read faster. */
  files(client: ProviderClient, repo: RepoRef, number: number, expected?: number | null): Promise<ChangedFiles>
  /** A whole file, for showing more around a change. Null when there is no such file. */
  fileContents(client: ProviderClient, repo: RepoRef, path: string, sha: string): Promise<string | null>
  /** Who can be asked for a review, and which labels there are. */
  choices(client: ProviderClient, repo: RepoRef): Promise<{ reviewers: HostUser[]; labels: string[] }>
  branches(client: ProviderClient, repo: RepoRef): Promise<{ branches: string[]; truncated: boolean }>
}

/** Acting. Only as a person, never with a workspace's connection: see `actor.ts`. */
export interface ActingHost {
  /**
   * What this person may do now. A guide for the page: the host decides again when something is done.
   * `granted` is what the app they signed in through may do here, or null if they use none.
   */
  abilities(actor: ActorClient, repo: RepoRef, number: number, granted: Record<string, string> | null): Promise<Abilities>
  /**
   * Does one thing. The commit has just been compared with the one the person saw; where the host
   * can compare it too, it is sent along, which leaves no moment in between.
   */
  act(actor: ActorClient, repo: RepoRef, number: number, action: Action, headSha: string): Promise<ActionResult>
  /**
   * What else the host merges along with this one, as things are now. Null when it is only this one.
   * Throws if that cannot be told for certain. Hosts without stacks leave it out.
   */
  stack?(actor: ActorClient, repo: RepoRef, number: number): Promise<Stack | null>
  /** What became of something the host accepted but had not finished. */
  outcome?(actor: ActorClient, repo: RepoRef, number: number, hostRef: string): Promise<Outcome>
  /** Opens a pull request between two branches of the repository. Returns its number. */
  open(actor: ActorClient, repo: RepoRef, input: NewPull): Promise<number>
}

/**
 * Whether a branch can only change through pull requests. `unknown`: the host does not say, or not to
 * this account.
 */
export type Protection = 'protected' | 'missing' | 'unknown'

/** A check that failed, with what it had to say. All of it is untrusted: the code that was checked can have printed it. */
export interface FailedCheck {
  id: string
  name: string
  /** Null if there is nothing to read, or this account may not. */
  output: string | null
}

/** What agents need to know about a repository. Only reads. */
export interface AgentHost {
  /** As whoever the client belongs to sees it. */
  repository(client: ProviderClient, repo: RepoRef): Promise<{
    name: string
    visibility: 'public' | 'private' | 'internal' | 'unknown'
    canWrite: boolean
    defaultBranch: string | null
  }>
  /** The commit a branch is at, or null if there is no such branch. */
  branchCommit(client: ProviderClient, repo: RepoRef, branch: string): Promise<string | null>
  protection(client: ProviderClient, repo: RepoRef, branch: string): Promise<Protection>
  /** `isComplete`: false if there may be more that failed, or if some checks could not be read. */
  failedChecks(client: ProviderClient, repo: RepoRef, commit: string): Promise<{ checks: FailedCheck[]; isComplete: boolean }>
  /** Where git fetches it from. */
  cloneUrl(baseUrl: string, name: string): string
}

export interface CodeHost extends ReadingHost, ActingHost {
  listRepositories(client: ProviderClient, method: Method): Promise<RepositoryList>
  /** Missing where agents cannot work yet. */
  agents?: AgentHost
  /** Missing where they cannot publish. */
  publishing?: PublishingHost
  /** Missing where they cannot review. */
  reviewing?: ReviewingHost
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

/** A comment on lines of the new or the old version. The lines are known to be part of the changes. */
export interface LineComment {
  path: string
  previousPath: string | null
  side: Side
  line: number
  startLine: number | null
  /** The same line in both versions. One is null when it was added or removed. */
  oldLine: number | null
  newLine: number | null
  body: string
}

export type Action =
  | { kind: 'comment'; body: string }
  | { kind: 'edit_comment'; commentId: string; body: string }
  | { kind: 'delete_comment'; commentId: string }
  | { kind: 'review'; verdict: 'comment' | 'approve' | 'request_changes'; body: string; comments: LineComment[] }
  | { kind: 'reply'; threadId: string; body: string }
  | { kind: 'resolve'; threadId: string; resolved: boolean }
  | { kind: 'request_reviewers'; add: HostUser[]; remove: HostUser[] }
  /** `stack`: what the person was told would be merged too. It was compared with what is there just before, which the host does not do again. */
  | { kind: 'merge' | 'enable_auto_merge'; method: MergeMethod; title?: string; message?: string; stack?: SeenStack }
  | { kind: 'edit'; title?: string; description?: string }
  | { kind: 'labels'; labels: string[] }
  | { kind: 'disable_auto_merge' | 'update_branch' | 'draft' | 'ready' | 'close' | 'reopen' | 'rerun_checks' }

export interface ActionResult {
  /** `pending`: accepted, and still going on. `partial`: some of it was done, as `message` says. */
  result: 'done' | 'pending' | 'partial'
  message?: string
  hostRef?: string
}

export type Outcome = 'pending' | 'merged' | 'queued' | 'failed'

export interface NewPull {
  title: string
  description: string
  source: string
  target: string
  draft: boolean
}

export type MergeMethod = 'merge' | 'squash' | 'rebase' | 'queue'

/** An open pull request below another one in a stack. */
export interface Layer {
  number: number
  title: string
  url: string | null
  headSha: string
  isDraft: boolean
}

/** Merging a pull request in a stack merges every open one below it too, all into `base`. */
export interface Stack {
  base: string
  /** From the one right below down to the bottom. Never empty. */
  below: Layer[]
}

/** The part of a stack that must not have changed since someone agreed to merge it. */
export interface SeenStack {
  base: string
  below: Pick<Layer, 'number' | 'headSha'>[]
}

export interface Abilities {
  /** The commit it is at, as the host says now. */
  headSha: string
  /**
   * What to offer. Missing: this person can never do it, so it is not shown. A reason: they could,
   * but not at the moment.
   */
  can: Partial<Record<ActionKind, { reason: string | null }>>
  /** What this host has no way to do from outside, so the page links to it instead. */
  elsewhere: ActionKind[]
  /** Only the ones the repository allows, its usual one first. */
  mergeMethods: { method: MergeMethod; title: string; message: string }[]
  /**
   * What is merged along with it, if anything. `reason`: why the host would not merge that one now.
   * `note`: something to know about it that does not stop the host.
   */
  stack: (Omit<Stack, 'below'> & { below: (Layer & { reason: string | null; note: string | null })[] }) | null
  /** Permissions that are missing, in the host's words. Without them some of the above is left out. */
  missing: { permissions: string[]; who: 'you' | 'account' | 'administrator' } | null
  /** Whether a comment can be about several lines. */
  multiLine: boolean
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

/** Finds a line in a file's changes. Null if it is not among them, so it cannot be commented on. */
export function locate(patch: string | null, side: Side, line: number): { oldLine: number | null; newLine: number | null } | null {
  let [oldAt, newAt] = [0, 0]
  for (const text of patch?.split('\n') ?? []) {
    const hunk = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(text)
    if (hunk) {
      ;[oldAt, newAt] = [Number(hunk[1]), Number(hunk[2])]
      continue
    }
    const sign = text[0]
    if (sign === '\\') continue
    const found = { oldLine: sign === '+' ? null : oldAt, newLine: sign === '-' ? null : newAt }
    if ((side === 'old' ? found.oldLine : found.newLine) === line) return found
    if (sign !== '+') oldAt += 1
    if (sign !== '-') newAt += 1
  }
  return null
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
