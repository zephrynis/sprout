/**
 * Placeholder inbox data and the types the inbox UI is built on.
 * Replace `placeholderNotifications` with real data once there is a backend.
 */

export type NotificationType = 'assignment' | 'mention' | 'comment' | 'status' | 'review'

export const NOTIFICATION_TYPES: { value: NotificationType; label: string }[] = [
  { value: 'assignment', label: 'Assignments' },
  { value: 'mention', label: 'Mentions' },
  { value: 'comment', label: 'Comments' },
  { value: 'status', label: 'Status changes' },
  { value: 'review', label: 'Review requests' },
]

/** A file attached to a comment. Only its details are kept; nothing is uploaded yet. */
export interface Attachment {
  name: string
  /** Size in bytes. */
  size: number
}

export type IssueStatus = 'backlog' | 'todo' | 'in_progress' | 'done'
export type IssuePriority = 'none' | 'urgent' | 'high' | 'medium' | 'low'

/** A pointer to another issue, with just enough to show it in a list. */
export interface IssueRef {
  key: string
  title: string
  status: IssueStatus
}

/** A pointer to a pull request, with just enough to show it in a list. */
export interface PullRequestRef {
  repo: string
  number: number
  title: string
  state: PullRequestState
}

export interface Issue {
  kind: 'issue'
  key: string
  title: string
  description: string
  status: IssueStatus
  priority: IssuePriority
  assignee: string | null
  /** Id of the team that owns the issue. */
  teamId: string
  /** Due date as `YYYY-MM-DD`, or null when none is set. */
  deadline: string | null
  /** The project this issue belongs to, if any. */
  project: string | null
  labels: string[]
  linkedPullRequests: PullRequestRef[]
  /** Issues that must be finished before this one can be. */
  blockedBy: IssueRef[]
  /** Issues that are waiting on this one. */
  blocking: IssueRef[]
  related: IssueRef[]
  /** Timeline of events, oldest first. */
  activity: ActivityEvent[]
}

export type PullRequestState = 'draft' | 'open' | 'merged' | 'closed'
export type ChecksState = 'passing' | 'failing' | 'pending'
/** One CI job that ran against the pull request. */
export interface CheckRun {
  name: string
  state: ChecksState
  /** How long it took, or how long it has been running. */
  duration: string
}

export type ReviewState = 'approved' | 'changes_requested' | 'pending'

export type ActivityType =
  // Issues
  | 'created'
  | 'assigned'
  | 'status_changed'
  | 'labeled'
  | 'pull_request_linked'
  // Pull requests
  | 'opened'
  | 'review_requested'
  | 'pushed'
  | 'commented'
  | 'approved'
  | 'changes_requested'
  | 'auto_merge_enabled'
  | 'merged'
  | 'closed'

/** A reply in the thread under a comment. */
export interface Reply {
  id: string
  actor: string
  body: string
  time: string
  attachments?: Attachment[]
}

/** One entry in an issue's or pull request's timeline. */
export interface ActivityEvent {
  id: string
  type: ActivityType
  actor: string
  time: string
  /**
   * What the event points at: the person assigned or asked to review, the new status or label,
   * the linked pull request, the commits pushed, the branch merged into, or the file commented on.
   */
  target?: string
  /** Text written by the actor, for comments and reviews. */
  body?: string
  attachments?: Attachment[]
  /** Replies to this event's text, oldest first. */
  replies?: Reply[]
}

/** One step of a pull request's guide: a part of the change, in suggested reading order. */
export interface GuideStep {
  title: string
  body: string
  /** Paths of the files this step covers. */
  files: string[]
}

export interface DiffLine {
  type: 'add' | 'remove' | 'context'
  text: string
}

export type FileCategory = 'implementation' | 'tests' | 'documentation' | 'configuration'

/** Display order and names for the groups of changed files. */
export const FILE_CATEGORIES: { value: FileCategory; label: string }[] = [
  { value: 'implementation', label: 'Implementation' },
  { value: 'tests', label: 'Tests' },
  { value: 'documentation', label: 'Documentation' },
  { value: 'configuration', label: 'Configuration' },
]

export interface DiffFile {
  path: string
  category: FileCategory
  additions: number
  deletions: number
  lines: DiffLine[]
  /** Whether the current user has ticked this file off as reviewed. */
  reviewed?: boolean
}

/** Labels that can be applied to a pull request. */
export const PULL_REQUEST_LABELS = ['Bug', 'Feature', 'Refactor', 'Dependencies', 'Needs tests']

export interface PullRequest {
  kind: 'pull_request'
  repo: string
  number: number
  /** Web address of the pull request on the git host. */
  url: string
  /** The issue this pull request resolves, if it is linked to one. */
  linkedIssue: { key: string; title: string } | null
  labels: string[]
  title: string
  description: string
  state: PullRequestState
  author: string
  sourceBranch: string
  targetBranch: string
  additions: number
  deletions: number
  /** Overall result across `checkRuns`. */
  checks: ChecksState
  checkRuns: CheckRun[]
  reviewers: { name: string; state: ReviewState }[]
  /** Timeline of events, oldest first. */
  activity: ActivityEvent[]
  guide: GuideStep[]
  /** Every changed file, with its diff. */
  files: DiffFile[]
}

/** What a notification is about; the detail pane renders one view per kind. */
export type NotificationSubject = Issue | PullRequest

export interface Notification {
  id: string
  type: NotificationType
  /** Who triggered the notification. */
  actor: string
  /** What they did, phrased to follow the actor's name. */
  action: string
  subject: NotificationSubject
  time: string
  unread: boolean
}

/** Short reference shown in lists and headers: `ENG-142` or `#482`. */
export function subjectRef(subject: NotificationSubject) {
  return subject.kind === 'issue' ? subject.key : `#${subject.number}`
}

export function initials(name: string) {
  return name
    .split(' ')
    .map((part) => part[0])
    .slice(0, 2)
    .join('')
    .toUpperCase()
}

export const placeholderNotifications: Notification[] = [
  {
    id: 'n1',
    type: 'assignment',
    actor: 'Priya Nair',
    action: 'assigned you to',
    time: '12m',
    unread: true,
    subject: {
      kind: 'issue',
      key: 'ENG-142',
      title: 'Session expires while a form is still open',
      description:
        'Long forms lose their contents when the session times out mid-edit. We should either refresh the session while the user is typing or keep a local draft and restore it after signing back in.',
      status: 'todo',
      priority: 'high',
      assignee: 'Alex Rivera',
      teamId: 'engineering',
      deadline: '2026-12-20',
      project: 'Auth hardening',
      labels: ['Bug', 'Auth'],
      linkedPullRequests: [
        { repo: 'sprout/web', number: 311, title: 'Keep a local draft of open forms', state: 'draft' },
      ],
      blockedBy: [
        { key: 'ENG-131', title: 'Expose session expiry time to the client', status: 'in_progress' },
      ],
      blocking: [{ key: 'ENG-150', title: 'Autosave for the issue editor', status: 'todo' }],
      related: [
        { key: 'ENG-97', title: 'Sign-in redirect loses the original URL', status: 'done' },
        { key: 'DES-61', title: 'Session timeout warning banner', status: 'backlog' },
      ],
      activity: [
        { id: 'a1', type: 'created', actor: 'Priya Nair', time: '2d' },
        { id: 'a2', type: 'labeled', actor: 'Priya Nair', target: 'Bug', time: '2d' },
        { id: 'a3', type: 'status_changed', actor: 'Priya Nair', target: 'Todo', time: '1d' },
        {
          id: 'a4',
          type: 'pull_request_linked',
          actor: 'Jonas Weber',
          target: '#311 Keep a local draft of open forms',
          time: '3h',
        },
        { id: 'a5', type: 'assigned', actor: 'Priya Nair', target: 'Alex Rivera', time: '12m' },
        {
          id: 'a6',
          type: 'commented',
          actor: 'Priya Nair',
          time: '12m',
          body: 'Two customers reported this last week. Assigning to you since you worked on the session refresh.',
        },
      ],
    },
  },
  {
    id: 'n2',
    type: 'review',
    actor: 'Jonas Weber',
    action: 'requested your review on',
    time: '40m',
    unread: true,
    subject: {
      kind: 'pull_request',
      repo: 'sprout/api',
      number: 482,
      url: 'https://github.com/sprout/api/pull/482',
      linkedIssue: { key: 'ENG-138', title: 'Rate limit the public API' },
      labels: ['Feature'],
      title: 'Add per-key rate limiting to the public API',
      description:
        'Adds a sliding-window limiter keyed on the API key, with limits configurable per plan. Requests over the limit get a 429 with a Retry-After header.\n\nCloses ENG-138.',
      state: 'open',
      author: 'Jonas Weber',
      sourceBranch: 'jonas/eng-138-rate-limit',
      targetBranch: 'main',
      additions: 312,
      deletions: 48,
      checks: 'passing',
      checkRuns: [
        { name: 'Lint', state: 'passing', duration: '38s' },
        { name: 'Typecheck', state: 'passing', duration: '1m 4s' },
        { name: 'Unit tests', state: 'passing', duration: '2m 51s' },
        { name: 'Integration tests', state: 'passing', duration: '6m 12s' },
      ],
      reviewers: [
        { name: 'Alex Rivera', state: 'pending' },
        { name: 'Mei Tanaka', state: 'approved' },
      ],
      activity: [
        { id: 'a1', type: 'opened', actor: 'Jonas Weber', time: '2h' },
        { id: 'a2', type: 'review_requested', actor: 'Jonas Weber', target: 'Mei Tanaka', time: '2h' },
        { id: 'a3', type: 'pushed', actor: 'Jonas Weber', target: '2 commits', time: '1h' },
        {
          id: 'a4',
          type: 'commented',
          actor: 'Mei Tanaka',
          time: '50m',
          body: 'Should the Redis keys expire on their own, in case a key stops being used?',
        },
        { id: 'a5', type: 'review_requested', actor: 'Jonas Weber', target: 'Alex Rivera', time: '40m' },
        {
          id: 'a6',
          type: 'approved',
          actor: 'Mei Tanaka',
          time: '25m',
          body: 'Looks good once the expiry question is settled.',
        },
        { id: 'a7', type: 'auto_merge_enabled', actor: 'Jonas Weber', time: '20m' },
      ],
      guide: [
        {
          title: 'Start with the limiter',
          body: 'The sliding-window algorithm lives here. Each request adds a timestamp to a sorted set for its API key and counts the entries inside the window.',
          files: ['src/ratelimit/limiter.ts', 'src/ratelimit/errors.ts'],
        },
        {
          title: 'Then the middleware that applies it',
          body: 'The middleware looks up the plan for the API key, asks the limiter for a decision and, when over the limit, responds with 429 and a Retry-After header.',
          files: ['src/middleware/rate-limit.ts'],
        },
        {
          title: 'The per-plan limits',
          body: 'Limits are plain configuration so they can be tuned without a deploy of the limiter itself.',
          files: ['config/plans.ts'],
        },
        {
          title: 'Tests for both layers',
          body: 'The limiter is tested directly against a fake Redis, and the middleware through a request that has used up its key.',
          files: [
            'test/ratelimit/limiter.test.ts',
            'test/middleware/rate-limit.test.ts',
            'test/helpers/redis.ts',
          ],
        },
        {
          title: 'Docs and changelog',
          body: 'The public API docs gain a page on limits, and the change is noted for the next release.',
          files: ['docs/api/rate-limits.md', 'CHANGELOG.md'],
        },
      ],
      files: [
        {
          path: 'src/ratelimit/limiter.ts',
          category: 'implementation',
          additions: 9,
          deletions: 0,
          lines: [
            { type: 'add', text: 'export async function consume(key: string, limit: number, windowMs: number) {' },
            { type: 'add', text: '  const now = Date.now()' },
            { type: 'add', text: '  const bucket = `ratelimit:${key}`' },
            { type: 'add', text: '  await redis.zremrangebyscore(bucket, 0, now - windowMs)' },
            { type: 'add', text: '  const used = await redis.zcard(bucket)' },
            { type: 'add', text: '  if (used >= limit) return { allowed: false, retryAfterMs: windowMs }' },
            { type: 'add', text: '  await redis.zadd(bucket, now, `${now}:${crypto.randomUUID()}`)' },
            { type: 'add', text: '  return { allowed: true, remaining: limit - used - 1 }' },
            { type: 'add', text: '}' },
          ],
        },
        {
          path: 'src/middleware/rate-limit.ts',
          category: 'implementation',
          additions: 6,
          deletions: 2,
          lines: [
            { type: 'context', text: 'export async function rateLimit(req: Request, next: Next) {' },
            { type: 'remove', text: '  // TODO: no limits yet' },
            { type: 'remove', text: '  return next(req)' },
            { type: 'add', text: '  const plan = await planFor(req.apiKey)' },
            { type: 'add', text: '  const result = await consume(req.apiKey, plan.limit, plan.windowMs)' },
            { type: 'add', text: '  if (!result.allowed) {' },
            { type: 'add', text: '    return tooManyRequests(result.retryAfterMs)' },
            { type: 'add', text: '  }' },
            { type: 'add', text: '  return next(req)' },
            { type: 'context', text: '}' },
          ],
        },
        {
          path: 'config/plans.ts',
          category: 'configuration',
          additions: 2,
          deletions: 2,
          lines: [
            { type: 'context', text: 'export const plans = {' },
            { type: 'remove', text: "  free: { name: 'Free' }," },
            { type: 'remove', text: "  pro: { name: 'Pro' }," },
            { type: 'add', text: "  free: { name: 'Free', limit: 60, windowMs: 60_000 }," },
            { type: 'add', text: "  pro: { name: 'Pro', limit: 600, windowMs: 60_000 }," },
            { type: 'context', text: '}' },
          ],
        },
        {
          path: 'src/ratelimit/errors.ts',
          category: 'implementation',
          additions: 5,
          deletions: 0,
          lines: [
            { type: 'add', text: 'export class RateLimitedError extends Error {' },
            { type: 'add', text: '  constructor(readonly retryAfterMs: number) {' },
            { type: 'add', text: "    super('Rate limit exceeded')" },
            { type: 'add', text: '  }' },
            { type: 'add', text: '}' },
          ],
        },
        {
          path: 'test/ratelimit/limiter.test.ts',
          category: 'tests',
          additions: 8,
          deletions: 0,
          lines: [
            { type: 'add', text: "test('allows requests under the limit', async () => {" },
            { type: 'add', text: "  const result = await consume('key', 2, 1000)" },
            { type: 'add', text: '  expect(result.allowed).toBe(true)' },
            { type: 'add', text: '})' },
            { type: 'add', text: "test('rejects requests over the limit', async () => {" },
            { type: 'add', text: "  await consume('key', 1, 1000)" },
            { type: 'add', text: "  expect((await consume('key', 1, 1000)).allowed).toBe(false)" },
            { type: 'add', text: '})' },
          ],
        },
        {
          path: 'test/middleware/rate-limit.test.ts',
          category: 'tests',
          additions: 5,
          deletions: 0,
          lines: [
            { type: 'add', text: "test('responds with 429 and Retry-After when limited', async () => {" },
            { type: 'add', text: '  const response = await request(app, { apiKey: exhaustedKey })' },
            { type: 'add', text: '  expect(response.status).toBe(429)' },
            { type: 'add', text: "  expect(response.headers.get('Retry-After')).toBeDefined()" },
            { type: 'add', text: '})' },
          ],
        },
        {
          path: 'test/helpers/redis.ts',
          category: 'tests',
          additions: 1,
          deletions: 1,
          lines: [
            { type: 'context', text: 'export function createTestRedis() {' },
            { type: 'remove', text: '  return new FakeRedis()' },
            { type: 'add', text: '  return new FakeRedis({ sortedSets: true })' },
            { type: 'context', text: '}' },
          ],
        },
        {
          path: 'docs/api/rate-limits.md',
          category: 'documentation',
          additions: 4,
          deletions: 0,
          lines: [
            { type: 'add', text: '# Rate limits' },
            { type: 'add', text: '' },
            { type: 'add', text: 'Requests are limited per API key. Free keys get 60 requests a minute and Pro keys 600.' },
            { type: 'add', text: 'When a key is over its limit the API responds with 429 and a Retry-After header.' },
          ],
        },
        {
          path: 'CHANGELOG.md',
          category: 'documentation',
          additions: 1,
          deletions: 0,
          lines: [
            { type: 'context', text: '## Unreleased' },
            { type: 'add', text: '- Added per-key rate limiting to the public API.' },
          ],
        },
      ],
    },
  },
  {
    id: 'n3',
    type: 'comment',
    actor: 'Mei Tanaka',
    action: 'commented on',
    time: '3h',
    unread: false,
    subject: {
      kind: 'issue',
      key: 'DES-57',
      title: 'Empty states for lists',
      description:
        'Every list needs an empty state that explains what belongs there and offers the obvious next action.',
      status: 'in_progress',
      priority: 'medium',
      assignee: 'Mei Tanaka',
      teamId: 'design',
      deadline: null,
      project: null,
      labels: ['Design'],
      linkedPullRequests: [],
      blockedBy: [],
      blocking: [],
      related: [{ key: 'DES-52', title: 'Illustration style for empty states', status: 'done' }],
      activity: [
        { id: 'a1', type: 'created', actor: 'Mei Tanaka', time: '4d' },
        { id: 'a2', type: 'assigned', actor: 'Mei Tanaka', target: 'Mei Tanaka', time: '4d' },
        { id: 'a3', type: 'status_changed', actor: 'Mei Tanaka', target: 'In progress', time: '1d' },
        {
          id: 'a4',
          type: 'commented',
          actor: 'Alex Rivera',
          time: '5h',
          body: 'Should the inbox empty state differ when filters are active?',
        },
        {
          id: 'a5',
          type: 'commented',
          actor: 'Mei Tanaka',
          time: '3h',
          body: 'Yes. With filters on it should say nothing matches and offer to clear them.',
        },
      ],
    },
  },
  {
    id: 'n4',
    type: 'status',
    actor: 'Priya Nair',
    action: 'merged',
    time: '1d',
    unread: false,
    subject: {
      kind: 'pull_request',
      repo: 'sprout/api',
      number: 467,
      url: 'https://github.com/sprout/api/pull/467',
      linkedIssue: { key: 'ENG-120', title: 'Move background jobs off cron' },
      labels: ['Refactor'],
      title: 'Migrate background jobs to the new queue',
      description: 'Moves the remaining cron-driven jobs onto the queue workers and removes the old scheduler.',
      state: 'merged',
      author: 'Alex Rivera',
      sourceBranch: 'alex/eng-120-queue-migration',
      targetBranch: 'main',
      additions: 540,
      deletions: 1210,
      checks: 'passing',
      checkRuns: [
        { name: 'Lint', state: 'passing', duration: '41s' },
        { name: 'Unit tests', state: 'passing', duration: '3m 2s' },
      ],
      reviewers: [{ name: 'Priya Nair', state: 'approved' }],
      activity: [
        { id: 'a1', type: 'opened', actor: 'Alex Rivera', time: '3d' },
        { id: 'a2', type: 'review_requested', actor: 'Alex Rivera', target: 'Priya Nair', time: '3d' },
        {
          id: 'a3',
          type: 'changes_requested',
          actor: 'Priya Nair',
          time: '2d',
          body: 'The digest job still needs a retry policy before the old scheduler goes away.',
        },
        { id: 'a4', type: 'pushed', actor: 'Alex Rivera', target: '1 commit', time: '2d' },
        { id: 'a5', type: 'approved', actor: 'Priya Nair', time: '1d' },
        { id: 'a6', type: 'merged', actor: 'Priya Nair', target: 'main', time: '1d' },
      ],
      guide: [],
      files: [
        {
          path: 'src/jobs/scheduler.ts',
          category: 'implementation',
          additions: 0,
          deletions: 3,
          lines: [
            { type: 'remove', text: "cron.schedule('*/5 * * * *', syncInvoices)" },
            { type: 'remove', text: "cron.schedule('0 * * * *', pruneSessions)" },
            { type: 'remove', text: "cron.schedule('0 3 * * *', sendDigests)" },
          ],
        },
        {
          path: 'test/jobs/queue.test.ts',
          category: 'tests',
          additions: 4,
          deletions: 0,
          lines: [
            { type: 'add', text: "test('digest job retries after a failure', async () => {" },
            { type: 'add', text: '  await runWithFailures(sendDigests, 1)' },
            { type: 'add', text: '  expect(queue.completed).toContain(sendDigests.name)' },
            { type: 'add', text: '})' },
          ],
        },
        {
          path: 'docs/operations/jobs.md',
          category: 'documentation',
          additions: 1,
          deletions: 1,
          lines: [
            { type: 'remove', text: 'Jobs run from the cron scheduler on the API host.' },
            { type: 'add', text: 'Jobs run on the queue workers. Retries and schedules are set per job.' },
          ],
        },
      ],
    },
  },
]
