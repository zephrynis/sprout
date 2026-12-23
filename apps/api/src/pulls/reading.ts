/** Finding and showing pull requests: from the database for lists, and live from the host for a page. */
import { createHash } from 'node:crypto'
import { type SQL, and, desc, eq, gt, inArray, or, sql } from 'drizzle-orm'
import { z } from 'zod'
import type { Auth } from '../auth.ts'
import { type ChangedFiles, type PullVersion, isSameVersion } from '../connections/code-host.ts'
import { ProviderError } from '../connections/client.ts'
import { db } from '../db/client.ts'
import { connections, integrations, pullRequestActions, pullRequestReviewed, pullRequests, repositories } from '../db/schema.ts'
import { ApiError, notFound } from '../http.ts'
import { categoryOf, patchHash } from './categories.ts'
import { issuesOf } from './links.ts'
import { type PageKey, forgetRepository, keptPage } from './pages-cache.ts'
import { enqueue } from './queue.ts'
import { type PullRow, isRefusal, readThrough } from './sync.ts'

export const PULL_STATES = ['draft', 'open', 'merged', 'closed'] as const
const LIST_LIMIT = 300

export interface FoundPull {
  pull: PullRow
  repository: typeof repositories.$inferSelect
  integration: typeof integrations.$inferSelect
  /** The workspace's connection it is read through. */
  connection: typeof connections.$inferSelect
}

/** A pull request of the person's present workspace. Any other does not seem to exist. */
export async function findPull(auth: Pick<Auth, 'workspace'>, id: string): Promise<FoundPull> {
  const [row] = z.uuid().safeParse(id).success
    ? await db
        .select({ pull: pullRequests, repository: repositories, integration: integrations, connection: connections })
        .from(pullRequests)
        .innerJoin(repositories, eq(repositories.id, pullRequests.repositoryId))
        .innerJoin(integrations, eq(integrations.id, repositories.integrationId))
        .innerJoin(connections, eq(connections.id, repositories.connectionId))
        .where(and(eq(pullRequests.id, id), eq(repositories.workspaceId, auth.workspace.id)))
    : []
  if (!row) throw notFound('Pull request')
  return row
}

/** The host accounts someone has connected, which is how Sprout knows that a pull request is theirs. */
export async function accountsOf(userId: string) {
  const rows = await db
    .select({ integrationId: connections.integrationId, accountId: connections.accountId })
    .from(connections)
    .where(and(eq(connections.ownerType, 'personal'), eq(connections.userId, userId)))
  return rows.filter((row): row is { integrationId: string; accountId: string } => row.accountId !== null)
}

const summaryBody = ({ pull, repository, integration }: Pick<FoundPull, 'pull' | 'repository' | 'integration'>) => ({
  id: pull.id,
  number: pull.number,
  title: pull.title,
  url: pull.url,
  state: pull.state,
  author: pull.authorId && pull.authorName ? { id: pull.authorId, name: pull.authorName } : null,
  repository: { id: repository.id, name: repository.name },
  integration: { id: integration.id, name: integration.name, provider: integration.provider },
  additions: pull.additions,
  deletions: pull.deletions,
  coreAdditions: pull.coreAdditions,
  coreDeletions: pull.coreDeletions,
  reviewState: pull.reviewState,
  checksState: pull.checksState,
  autoMerge: pull.autoMerge,
  labels: pull.labels,
  openedAt: pull.openedAt,
  updatedAt: pull.hostUpdatedAt,
})

export async function listPulls(
  auth: Auth,
  { view, states, repositoryId }: { view: 'review' | 'created' | 'all'; states: (typeof PULL_STATES)[number][]; repositoryId?: string },
) {
  const accounts = await accountsOf(auth.user.id)
  let mine: SQL | undefined
  if (view !== 'all') {
    if (accounts.length === 0) return { hasAccount: false, pullRequests: [], truncated: false }
    mine = or(
      ...accounts.map(({ integrationId, accountId }) =>
        and(
          eq(repositories.integrationId, integrationId),
          view === 'created'
            ? eq(pullRequests.authorId, accountId)
            : sql`${pullRequests.reviewers} @> ${JSON.stringify([{ id: accountId, state: 'pending' }])}::jsonb`,
        ),
      ),
    )
  }
  const rows = await db
    .select({ pull: pullRequests, repository: repositories, integration: integrations })
    .from(pullRequests)
    .innerJoin(repositories, eq(repositories.id, pullRequests.repositoryId))
    .innerJoin(integrations, eq(integrations.id, repositories.integrationId))
    .where(
      and(
        eq(repositories.workspaceId, auth.workspace.id),
        inArray(pullRequests.state, states),
        repositoryId ? eq(repositories.id, repositoryId) : undefined,
        mine,
      ),
    )
    .orderBy(desc(pullRequests.hostUpdatedAt), desc(pullRequests.id))
    .limit(LIST_LIMIT + 1)
  const shown = rows.slice(0, LIST_LIMIT)
  const links = await issuesOf(db, shown.map(({ pull }) => pull.id))
  return {
    /** Whether Sprout knows any host account as this person's. */
    hasAccount: accounts.length > 0,
    truncated: rows.length > LIST_LIMIT,
    pullRequests: shown.map((row) => ({
      ...summaryBody(row),
      issues: links.filter((link) => link.pullRequestId === row.pull.id).map(({ key }) => key),
    })),
  }
}

/** Finds a pull request by its address at the host, or that of one of its pages. */
export async function findByUrl(auth: Auth, address: string) {
  const url = URL.parse(address)
  if (!url) return null
  const plain = `${url.origin}${url.pathname}`.replace(/\/+$/, '')
  const [row] = await db
    .select({ id: pullRequests.id })
    .from(pullRequests)
    .innerJoin(repositories, eq(repositories.id, pullRequests.repositoryId))
    .where(
      and(
        eq(repositories.workspaceId, auth.workspace.id),
        or(eq(pullRequests.url, plain), sql`starts_with(${plain}, ${pullRequests.url} || '/')`),
      ),
    )
    .limit(1)
  return row ?? null
}

export async function showPull(found: FoundPull) {
  const { pull } = found
  const links = await issuesOf(db, [pull.id])
  const merging = await db.$count(
    pullRequestActions,
    and(
      eq(pullRequestActions.pullRequestId, pull.id),
      eq(pullRequestActions.action, 'merge'),
      eq(pullRequestActions.result, 'pending'),
      gt(pullRequestActions.createdAt, new Date(Date.now() - 10 * 60_000)),
    ),
  )
  return {
    ...summaryBody(found),
    sourceBranch: pull.sourceBranch,
    targetBranch: pull.targetBranch,
    headSha: pull.headSha,
    changedFiles: pull.changedFiles,
    reviewers: pull.reviewers,
    mergedAt: pull.mergedAt,
    closedAt: pull.closedAt,
    syncedAt: pull.syncedAt,
    /** Someone here has asked for it to be merged, and the host has not finished yet. */
    isMerging: merging > 0 && (pull.state === 'open' || pull.state === 'draft'),
    issues: links.map(({ key, title, status }) => ({ key, title, status })),
  }
}

// ---------------------------------------------------------------------------
// Live from the host

/** Turns a host's refusal into an answer for the person reading. */
export function readingFailed(error: unknown): never {
  if (!(error instanceof ProviderError)) throw error
  if (error.status === 404) throw new ApiError(404, 'gone', 'It is no longer there, or Sprout can no longer read it.')
  // A clear no, as opposed to being out of reach: a page still showing an older copy has to take it away.
  if (isRefusal(error)) throw new ApiError(502, 'refused', error.message)
  throw new ApiError(502, 'provider_failed', error.message)
}

/**
 * Where a part of a page is kept. Anything that changes what the workspace may read makes it another
 * place, so a copy from before is never found: another connection, other credentials or repositories,
 * another address or app. While the integration is turned off there is no place at all.
 */
function placeOf({ pull, repository, integration, connection }: FoundPull, part: string): PageKey {
  if (!integration.enabled) {
    forgetRepository(repository.id)
    throw new ApiError(502, 'refused', `${integration.name} is turned off.`)
  }
  const scope = [
    repository.workspaceId, repository.id, repository.hostId,
    integration.id, integration.baseUrl, integration.config, integration.secrets,
    connection.id, connection.method, connection.accountId, connection.config, connection.status === 'expired',
    // A sign-in is renewed now and then without changing what it may read. A pasted token is only ever replaced.
    connection.method === 'token' ? connection.secrets : null,
  ]
  return { pullRequestId: pull.id, repositoryId: repository.id, part, scope: createHash('sha256').update(JSON.stringify(scope)).digest('hex') }
}

/**
 * Whether any copy counts, however new. Not while something is wrong with the connection or the
 * repository: access that was withdrawn at the host shows up there first.
 */
const isTrusted = ({ repository, connection }: FoundPull) => connection.status === 'active' && repository.error === null

/** With `last`, the last known copy will do, if there is one. `asOf` then says from when it is. */
export async function readConversation(found: FoundPull, { last = false } = {}) {
  const { pull, repository } = found
  const { value, asOf } = await keptPage(
    placeOf(found, 'conversation'),
    () => readThrough(repository, (client, code) => code.conversation(client, repository, pull.number)),
    {
      last,
      isTrusted: isTrusted(found),
      confirmedAt: repository.syncedAt,
      confirm: () => readThrough(repository, (client, code) => code.version(client, repository, pull.number)),
    },
  )
  return { ...value, asOf }
}

/** Never an old copy: people decide by these whether to merge. */
export async function readChecks(found: FoundPull) {
  const { pull, repository } = found
  const read = () => readThrough(repository, (client, code) => code.checks(client, repository, pull.headSha, pull.number))
  return (await keptPage(placeOf(found, `checks/${pull.headSha}`), read, { isBrief: true, isTrusted: isTrusted(found) })).value
}

/** Up to this many arrive in one answer. */
const FILES_AT_ONCE = 50

/** The changes, and the commit they belong to: reviews and merges are about that commit and no other. */
export async function readFiles(found: FoundPull): Promise<ChangedFiles & { headSha: string }> {
  const { pull, repository } = found
  const { value: read } = await keptPage(
    placeOf(found, 'files'),
    () =>
      readThrough(repository, async (client, code) => {
        // What is there afterwards has to be what was there before. For a single answer, what Sprout knew
        // already will do as before, which saves a request. Several need the host's own word on it.
        const known: PullVersion = { headSha: pull.headSha, targetBranch: pull.targetBranch, baseSha: null, updatedAt: pull.hostUpdatedAt }
        let before = (pull.changedFiles ?? 0) > FILES_AT_ONCE ? await code.version(client, repository, pull.number) : known
        for (let attempt = 0; ; attempt++) {
          const files = await code.files(client, repository, pull.number, pull.changedFiles)
          const now = await code.version(client, repository, pull.number)
          if (isSameVersion(before, now, files)) return { ...files, headSha: now.headSha }
          // Something changed in between, or since Sprout last looked, so it is not certain what was read.
          if (attempt === 3) throw new ProviderError('unavailable', 'It is changing at the moment. Try again shortly.')
          before = now
        }
      }),
    { isBrief: true, isTrusted: isTrusted(found) },
  )
  if (read.headSha !== pull.headSha) await enqueue(db, repository.id, [pull.number])
  return read
}

export async function showFiles(found: FoundPull, userId: string | null) {
  const { files, truncated, headSha } = await readFiles(found)
  const marks = userId
    ? await db
        .select({ path: pullRequestReviewed.path, patchHash: pullRequestReviewed.patchHash })
        .from(pullRequestReviewed)
        .where(and(eq(pullRequestReviewed.userId, userId), eq(pullRequestReviewed.pullRequestId, found.pull.id)))
    : []
  const marked = new Map(marks.map((mark) => [mark.path, mark.patchHash]))
  return {
    headSha,
    truncated,
    files: files.map((file) => {
      const hash = patchHash(file)
      return { ...file, category: categoryOf(file.path), hash, reviewed: marked.get(file.path) === hash }
    }),
  }
}

/** Files larger than this are not worth expanding, and would slow the browser down. */
const MAX_FILE_CHARACTERS = 1_000_000

/** A whole file as the pull request leaves it. Only files it changes, at the commit being shown. */
export async function readFile(found: FoundPull, path: string, sha: string) {
  const { files, headSha } = await readFiles(found)
  if (sha !== headSha || !files.some((file) => file.path === path && file.status !== 'removed')) throw notFound('File')
  const { repository } = found
  const { value: contents } = await keptPage(
    placeOf(found, `contents/${sha}/${path}`),
    () => readThrough(repository, (client, code) => code.fileContents(client, repository, path, sha)),
    { isBrief: true, isTrusted: isTrusted(found) },
  )
  if (contents === null) throw notFound('File')
  if (contents.length > MAX_FILE_CHARACTERS) throw new ApiError(400, 'too_large', 'This file is too large to show in full.')
  return contents
}
