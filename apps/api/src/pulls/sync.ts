/**
 * Copies what lists need from a host into the database. Reading twice does no harm: rows are
 * written under a lock, and an older answer never replaces a newer one.
 */
import { and, eq, gt, inArray, or, sql } from 'drizzle-orm'
import { type ProviderClient, ProviderError } from '../connections/client.ts'
import { type Checks, type CodeHost, type Conversation, type PullDetail, type PullSummary, isSameVersion } from '../connections/code-host.ts'
import { useConnection } from '../connections/credentials.ts'
import type { Transaction } from '../connections/lock.ts'
import { db } from '../db/client.ts'
import { pullRequestActions, pullRequests, repositories } from '../db/schema.ts'
import { agentReviewsOf } from './agent-reviews.ts'
import { countLines } from './categories.ts'
import { noteChanges, noteChecks } from './changes.ts'
import { closingKeys, lockMentioned, mentionedKeys, updateLinks } from './links.ts'
import { forgetPages } from './pages-cache.ts'
import { enqueue } from './queue.ts'
import type { RepositoryRow } from './repositories.ts'

export type PullRow = typeof pullRequests.$inferSelect

const MINUTE = 60_000
const DAY = 24 * 60 * MINUTE
/** How far back the first reading goes for pull requests that are finished, and how many it takes. */
const FIRST_DAYS = 90
const FIRST_LIMIT = 500
/** Allows for a host whose clock is a little behind. */
const OVERLAP = 10 * MINUTE
/** Checks often start a while after a push, and finishing them does not count as a change. */
const RECENT_PUSH = 30 * MINUTE
const CHECKS_PER_POLL = 20
/** How often to start over when a pull request changes while it is being read, and when to try again after that. */
const READ_TIMES = 3
const CHANGING_DELAY = MINUTE / 2

export async function loadRepository(id: string): Promise<RepositoryRow | null> {
  const [row] = await db.select().from(repositories).where(eq(repositories.id, id))
  return row ?? null
}

/** Reads from the host of a repository, through the workspace's connection. */
export const readThrough = <T>(repository: Pick<RepositoryRow, 'connectionId'>, read: (client: ProviderClient, code: CodeHost) => Promise<T>) =>
  useConnection(repository.connectionId, (client, { provider }) => read(client, provider.code!), { answers: true })

const summaryColumns = (pull: PullSummary) => ({
  title: pull.title,
  url: pull.url,
  state: pull.state,
  authorId: pull.author?.id ?? null,
  authorName: pull.author?.name ?? null,
  sourceBranch: pull.sourceBranch,
  targetBranch: pull.targetBranch,
  headSha: pull.headSha,
  labels: pull.labels,
  openedAt: pull.openedAt,
  hostUpdatedAt: pull.updatedAt,
  mergedAt: pull.mergedAt,
  closedAt: pull.closedAt,
})

/** Reads the list, adds what is new, and asks for the details of whatever has changed. */
export async function syncRepository(repository: RepositoryRow): Promise<void> {
  const startedAt = new Date()
  const isFirst = repository.syncedAt === null
  const found = await readThrough(repository, async (client, code) => {
    if (!isFirst) {
      const since = new Date(repository.syncedAt!.getTime() - OVERLAP)
      const changed = await code.changedPullRequests(client, repository, { since, limit: FIRST_LIMIT, etag: repository.etag })
      return { ...changed, details: changed.pulls && (await code.repository(client, repository)) }
    }
    const details = await code.repository(client, repository)
    const named = { hostId: repository.hostId, name: details.name }
    const open = (await code.changedPullRequests(client, named, { since: new Date(0), limit: FIRST_LIMIT, openOnly: true })).pulls ?? []
    const recent = await code.changedPullRequests(client, named, { since: new Date(startedAt.getTime() - FIRST_DAYS * DAY), limit: FIRST_LIMIT })
    const known = new Set(open.map(({ number }) => number))
    const others = (recent.pulls ?? []).filter(({ number }) => !known.has(number))
    return { pulls: [...open, ...others].slice(0, FIRST_LIMIT), etag: recent.etag, details }
  })

  const queued = await db.transaction(async (tx) => {
    // Gone if it was hidden while the host was answering.
    const [still] = await tx.select({ id: repositories.id }).from(repositories).where(eq(repositories.id, repository.id)).for('update')
    if (!still) return []
    const pulls = found.pulls ?? []
    const known = pulls.length
      ? await tx
          .select({ number: pullRequests.number, hostUpdatedAt: pullRequests.hostUpdatedAt, syncedAt: pullRequests.syncedAt })
          .from(pullRequests)
          .where(and(eq(pullRequests.repositoryId, repository.id), inArray(pullRequests.number, pulls.map(({ number }) => number))))
      : []
    const before = new Map(known.map((row) => [row.number, row]))
    const added = pulls.filter(({ number }) => !before.has(number))
    if (added.length > 0) {
      const inserted = await tx
        .insert(pullRequests)
        .values(added.map((pull) => ({ repositoryId: repository.id, number: pull.number, ...summaryColumns(pull), ...(isFirst ? { pushedAt: pull.updatedAt } : {}) })))
        .onConflictDoNothing()
        .returning({ id: pullRequests.id, title: pullRequests.title, sourceBranch: pullRequests.sourceBranch })
      // Finished ones are not read in full, so what the list says has to do. It leaves out descriptions.
      const mentions = inserted.map((row) => ({ id: row.id, keys: mentionedKeys({ ...row, description: '' }) }))
      await lockMentioned(tx, repository.workspaceId, [...new Set(mentions.flatMap(({ keys }) => keys))])
      for (const { id, keys } of mentions) await updateLinks(tx, repository.workspaceId, id, keys)
    }
    // Only the details say what changed, so a known one is left as it is until they have been read.
    const isOpen = ({ state }: PullSummary) => state === 'open' || state === 'draft'
    const changed = pulls.filter((pull) => {
      const row = before.get(pull.number)
      return row ? row.hostUpdatedAt < pull.updatedAt : !isFirst || isOpen(pull)
    })
    await enqueue(tx, repository.id, changed.map(({ number }) => number))
    await tx
      .update(repositories)
      .set({
        ...(found.details
          ? { name: found.details.name, url: found.details.url, private: found.details.private, defaultBranch: found.details.defaultBranch }
          : {}),
        etag: found.etag,
        syncedAt: startedAt,
        error: null,
        errorAt: null,
      })
      .where(eq(repositories.id, repository.id))
    return changed.map(({ number }) => number)
  })
  if (!isFirst) await refreshChecks(repository, new Set(queued))
}

/** Checks finish without the pull request counting as changed, so ask about those that may have. */
async function refreshChecks(repository: RepositoryRow, except: Set<number>) {
  const rows = await db
    .select()
    .from(pullRequests)
    .where(
      and(
        eq(pullRequests.repositoryId, repository.id),
        inArray(pullRequests.state, ['open', 'draft']),
        or(eq(pullRequests.checksState, 'pending'), gt(pullRequests.pushedAt, new Date(Date.now() - RECENT_PUSH))),
      ),
    )
    .orderBy(sql`${pullRequests.pushedAt} desc`)
    .limit(CHECKS_PER_POLL)
  for (const row of rows) {
    if (except.has(row.number)) continue
    const checks = await readThrough(repository, (client, code) => code.checks(client, repository, row.headSha, row.number)).catch((error) => {
      // One commit that cannot be read says nothing about the repository.
      if (error instanceof ProviderError && error.isAnswer) return null
      throw error
    })
    if (!checks || checks.state === row.checksState) continue
    await db.transaction(async (tx) => {
      const [current] = await tx.select().from(pullRequests).where(eq(pullRequests.id, row.id)).for('update')
      // Something newer has been pushed: these results are about an older commit.
      if (!current || current.headSha !== row.headSha) return
      const [after] = await tx.update(pullRequests).set({ checksState: checks.state }).where(eq(pullRequests.id, row.id)).returning()
      await noteChecks(tx, repository, current, after)
    })
    forgetPages(row.id)
  }
}

/** Everything read about one pull request, before it is saved. */
export interface Reading {
  detail: PullDetail
  checks: Checks | null
  lines: ReturnType<typeof countLines> | null
  /** Only read when someone may have written something since. */
  conversation: Conversation | null
  /** It kept changing, so its lines could not be counted. */
  isChanging: boolean
}

/** Reads one pull request in full. Returns its row, or null if the repository is no longer shown. */
export async function syncPullRequest(repository: RepositoryRow, number: number): Promise<PullRow | null> {
  const [before] = await db
    .select()
    .from(pullRequests)
    .where(and(eq(pullRequests.repositoryId, repository.id), eq(pullRequests.number, number)))
  const reading = await readThrough(repository, async (client, code): Promise<Reading> => {
    for (let times = 1; ; times++) {
      const detail = await code.pullRequest(client, repository, number)
      const isOpen = detail.state === 'open' || detail.state === 'draft'
      const isNewCode = !before || isOtherDiff(before, detail) || before.coreAdditions === null
      const mayHaveComments = detail.updatedAt > repository.createdAt && (!before?.syncedAt || detail.updatedAt.getTime() !== before.hostUpdatedAt.getTime())
      const [checks, files, conversation] = await Promise.all([
        isOpen || !before?.syncedAt ? code.checks(client, repository, detail.headSha, number) : null,
        isNewCode ? code.files(client, repository, number, detail.changedFiles) : null,
        mayHaveComments ? code.conversation(client, repository, number).catch(withoutAnswer) : null,
      ])
      // The files do not say which commit they are from, so they only count if nothing has changed since.
      const isChanging = files !== null && !isSameVersion(detail, await code.version(client, repository, number), files)
      if (isChanging && times < READ_TIMES) continue
      // With only some of the files, the host's own totals are better than wrong ones.
      return { detail, checks, lines: files && !files.truncated && !isChanging ? countLines(files.files) : null, conversation, isChanging }
    }
  })
  const row = await db.transaction((tx) => save(tx, repository, number, reading))
  if (row && reading.isChanging) await enqueue(db, repository.id, [number], CHANGING_DELAY)
  if (row) forgetPages(row.id)
  return row
}

/** Whether the changed lines may be others than those counted before. Another target branch changes them without a push. */
const isOtherDiff = (before: PullRow, detail: PullDetail) => before.headSha !== detail.headSha || before.targetBranch !== detail.targetBranch

/** The host said no, as opposed to being out of reach or asking for a pause. */
export const isRefusal = (error: unknown): boolean => error instanceof ProviderError && (error.isAnswer || error.kind === 'rejected')

/** Some tokens may read a pull request but not its conversation. Everything else about it is still worth having. */
function withoutAnswer(error: unknown) {
  if (error instanceof ProviderError && error.isAnswer) return null
  throw error
}

async function save(tx: Transaction, repository: RepositoryRow, number: number, reading: Reading): Promise<PullRow | null> {
  const { detail, checks, lines } = reading
  const [still] = await tx.select({ id: repositories.id }).from(repositories).where(eq(repositories.id, repository.id)).for('key share')
  if (!still) return null
  await tx
    .insert(pullRequests)
    .values({ repositoryId: repository.id, number, ...summaryColumns(detail) })
    .onConflictDoNothing()
  const [before] = await tx
    .select()
    .from(pullRequests)
    .where(and(eq(pullRequests.repositoryId, repository.id), eq(pullRequests.number, number)))
    .for('update')
  // Someone else has saved something newer while the host was answering.
  if (before.syncedAt && detail.updatedAt < before.hostUpdatedAt) return before

  // Whoever asks an agent has not reviewed it themselves, although the host says so.
  const byAgents = await agentReviewsOf(tx, repository.id, number)
  const isByAgent = (accountId: string) => detail.reviews.filter(({ author }) => author?.id === accountId).every(({ id }) => byAgents.has(id))
  const reviewers = byAgents.size === 0 ? detail.reviewers : detail.reviewers.filter(({ id, state }) => state !== 'commented' || !isByAgent(id))

  const isNewCommit = before.headSha !== detail.headSha
  // No count is better than one of other lines, and makes the next reading count them.
  const kept = isOtherDiff(before, detail) ? null : before
  const [after] = await tx
    .update(pullRequests)
    .set({
      ...summaryColumns(detail),
      nodeId: detail.nodeId,
      additions: detail.additions ?? lines?.additions ?? kept?.additions ?? null,
      deletions: detail.deletions ?? lines?.deletions ?? kept?.deletions ?? null,
      changedFiles: detail.changedFiles ?? before.changedFiles,
      coreAdditions: lines?.coreAdditions ?? kept?.coreAdditions ?? null,
      coreDeletions: lines?.coreDeletions ?? kept?.coreDeletions ?? null,
      reviewState: detail.reviewState,
      reviewers,
      autoMerge: detail.autoMerge,
      ...(checks ? { checksState: checks.state } : {}),
      ...(isNewCommit ? { pushedAt: new Date() } : {}),
      syncedAt: new Date(),
    })
    .where(eq(pullRequests.id, before.id))
    .returning()
  const isForDefault = (detail.stackBase ?? detail.targetBranch) === repository.defaultBranch
  await updateLinks(tx, repository.workspaceId, after.id, mentionedKeys(detail), isForDefault ? closingKeys(detail.description) : [])
  // Whoever asked for it from Sprout may have closed the page before the host was done. That it is merged
  // does not show that theirs did it, and only they can ask the host: until then it is not certain.
  if (after.state === 'merged' && before.state !== 'merged') {
    await tx
      .update(pullRequestActions)
      .set({ result: 'unknown' })
      .where(and(eq(pullRequestActions.pullRequestId, after.id), eq(pullRequestActions.action, 'merge'), eq(pullRequestActions.result, 'pending')))
  }
  await noteChanges(tx, repository, before, after, detail, reading.conversation)
  return after
}
