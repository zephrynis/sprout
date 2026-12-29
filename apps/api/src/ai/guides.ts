/**
 * Guides to pull requests: one for each, shared by everyone who can read it, written when someone opens the page.
 * See docs/guides.md.
 *
 * Every attempt is counted and saved before the model is asked, under a lock on the workspace's connection. So two
 * people who open a page together ask once, and the daily limit holds however many requests arrive.
 */
import { randomUUID } from 'node:crypto'
import { and, eq, gt, lt } from 'drizzle-orm'
import type { Auth } from '../auth.ts'
import { ProviderError } from '../connections/client.ts'
import type { ChangedFiles } from '../connections/code-host.ts'
import { integrationsEnabled } from '../connections/credentials.ts'
import { type Transaction } from '../connections/lock.ts'
import { db } from '../db/client.ts'
import { agentExcludedRepositories, aiConnections, aiRequests, pullRequestGuides, pullRequests, repositories } from '../db/schema.ts'
import { notFound } from '../http.ts'
import { type FoundPull, readConversation, readFiles } from '../pulls/reading.ts'
import { readThrough } from '../pulls/sync.ts'
import { type Described, askForGuide, changesHash, readGuide } from './guide-text.ts'
import { ANSWER_MS, type AiConnection, ModelError, askModel, endpointOf } from './model.ts'

/** An attempt that is older was interrupted, such as by a restart. */
const LEASE_MS = ANSWER_MS + 60_000
const DAY = 24 * 60 * 60_000
/** How long to remember that a model was asked. */
const KEEP_REQUESTS = 30 * DAY

type Database = typeof db | Transaction
type GuideRow = typeof pullRequestGuides.$inferSelect

/** Why there can be no guide here. */
type Problem = 'not_connected' | 'private' | 'excluded' | 'empty'

export async function connectionOf(workspaceId: string): Promise<AiConnection | null> {
  const [connection] = await db.select().from(aiConnections).where(eq(aiConnections.workspaceId, workspaceId))
  return connection ?? null
}

/** How many guides were asked for in the last 24 hours. */
export const usedToday = (database: Database, workspaceId: string) =>
  database.$count(aiRequests, and(eq(aiRequests.workspaceId, workspaceId), gt(aiRequests.createdAt, new Date(Date.now() - DAY))))

/** Reads the repository anew, since the owners may have kept models out of it a moment ago. */
async function problemOf(database: Database, connection: AiConnection | null, repositoryId: string): Promise<Problem | null> {
  if (!connection || !integrationsEnabled()) return 'not_connected'
  const [row] = await database
    .select({ isPrivate: repositories.private, exclusionId: agentExcludedRepositories.id })
    .from(repositories)
    .leftJoin(
      agentExcludedRepositories,
      and(
        eq(agentExcludedRepositories.workspaceId, repositories.workspaceId),
        eq(agentExcludedRepositories.integrationId, repositories.integrationId),
        eq(agentExcludedRepositories.hostId, repositories.hostId),
      ),
    )
    .where(eq(repositories.id, repositoryId))
  if (!row) throw notFound('Pull request')
  if (row.exclusionId !== null) return 'excluded'
  return row.isPrivate && !connection.allowPrivateCode ? 'private' : null
}

const isWriting = (row: GuideRow | undefined) => row !== undefined && row.attemptId !== null && row.attemptedAt.getTime() > Date.now() - LEASE_MS

/** Why the last attempt at these changes came to nothing. */
function failureOf(row: GuideRow | undefined, hash: string) {
  if (!row || row.attemptHash !== hash || isWriting(row)) return null
  return row.attemptId === null ? row.failure : 'Writing it was interrupted.'
}

/** Whether opening the page is reason enough to write one. After a failure someone has to ask for it. */
const isDue = (row: GuideRow | undefined, hash: string) => !isWriting(row) && row?.changesHash !== hash && failureOf(row, hash) === null

/** What the page shows. Asks the host for the changes, so nothing is shown of what the workspace can no longer read. */
export async function showGuide({ pull, repository }: FoundPull, changes: ChangedFiles) {
  const connection = await connectionOf(repository.workspaceId)
  const problem = (await problemOf(db, connection, repository.id)) ?? (changes.files.length === 0 ? 'empty' : null)
  if (!connection || problem) return { problem, guide: null, isWriting: false, isDue: false, isLimitReached: false, failure: null }
  const [row] = await db.select().from(pullRequestGuides).where(eq(pullRequestGuides.pullRequestId, pull.id))
  const hash = changesHash(changes)
  const isLimitReached = (await usedToday(db, repository.workspaceId)) >= connection.dailyLimit
  return {
    problem,
    guide: row?.content ? { ...row.content, headSha: row.headSha!, model: row.model!, writtenAt: row.writtenAt!, isOutdated: row.changesHash !== hash } : null,
    isWriting: isWriting(row),
    /** Set if the page should ask for one now. */
    isDue: isDue(row, hash) && !isLimitReached,
    isLimitReached,
    failure: failureOf(row, hash),
  }
}

export const readGuidePage = async (found: FoundPull) => showGuide(found, await readFiles(found))

/** Saves that one is being written, or says that none should be. */
async function claim({ user }: Auth, { pull, repository }: FoundPull, hash: string, again: boolean) {
  const { workspaceId } = repository
  return db.transaction(async (tx) => {
    // Held until the end, so that attempts are counted one after the other.
    const [connection] = await tx.select().from(aiConnections).where(eq(aiConnections.workspaceId, workspaceId)).for('update')
    if (!connection || (await problemOf(tx, connection, repository.id))) return null
    const [still] = await tx.select({ id: pullRequests.id }).from(pullRequests).where(eq(pullRequests.id, pull.id)).for('key share')
    if (!still) throw notFound('Pull request')
    const [row] = await tx.select().from(pullRequestGuides).where(eq(pullRequestGuides.pullRequestId, pull.id)).for('update')
    if (isWriting(row) || !(again || isDue(row, hash))) return null
    if ((await usedToday(tx, workspaceId)) >= connection.dailyLimit) return null

    await tx.insert(aiRequests).values({ workspaceId, userId: user.id })
    await tx.delete(aiRequests).where(and(eq(aiRequests.workspaceId, workspaceId), lt(aiRequests.createdAt, new Date(Date.now() - KEEP_REQUESTS))))
    const attempt = { attemptId: randomUUID(), attemptedAt: new Date(), attemptHash: hash, failure: null }
    await tx
      .insert(pullRequestGuides)
      .values({ pullRequestId: pull.id, workspaceId, ...attempt })
      .onConflictDoUpdate({ target: pullRequestGuides.pullRequestId, set: attempt })
    return { attemptId: attempt.attemptId, connection }
  })
}

/** Those that are being written by this process. */
const underWay = new Set<Promise<void>>()
/** Waits for them. For tests. */
export const guidesWritten = () => Promise.all(underWay)

/** Asks the model and saves what came of it, unless the connection has been removed or another attempt has begun. */
async function write({ attemptId, connection }: { attemptId: string; connection: AiConnection }, headSha: string, described: Described) {
  let result: Partial<GuideRow>
  try {
    const { system, text, notSeen } = askForGuide(described)
    const content = readGuide(await askModel(endpointOf(connection), { system, text }), { ...described, notSeen })
    if (!content) throw new ModelError('The model did not answer with a guide.')
    result = { content, headSha, changesHash: changesHash(described), model: connection.model, writtenAt: new Date() }
  } catch (error) {
    const isKnown = error instanceof ModelError || error instanceof ProviderError
    if (!isKnown) console.error('Writing a guide failed:', error)
    result = { failure: isKnown ? error.message : 'Something went wrong on the server.' }
  }
  const save = (values: Partial<GuideRow>) =>
    db
      .update(pullRequestGuides)
      .set({ ...values, attemptId: null })
      .where(eq(pullRequestGuides.attemptId, attemptId))
  try {
    await save(result)
  } catch (error) {
    // Otherwise the page would say that it is being written until the attempt is too old. Only the cause is logged:
    // the error around it quotes the whole guide.
    console.error('Saving a guide failed:', error instanceof Error && error.cause instanceof Error ? error.cause.message : error)
    await save({ failure: 'The guide could not be saved.' })
  }
}

/**
 * Starts writing a guide and answers before it is done. Without `again`, only if there is none for these changes and
 * no attempt at one has failed.
 */
export async function startGuide(auth: Auth, found: FoundPull, again: boolean) {
  const { pull, repository } = found
  const changes = await readFiles(found)
  const shown = await showGuide(found, changes)
  if (shown.problem || shown.isWriting || shown.isLimitReached || !(again || shown.isDue)) return shown

  // Asked right before the code is sent: it may have become private since Sprout last looked.
  const { private: isPrivate, name } = await readThrough(repository, (client, code) => code.repository(client, repository))
  if (isPrivate !== repository.private) await db.update(repositories).set({ private: isPrivate }).where(eq(repositories.id, repository.id))
  // A guide can do without the description. It is hostile text at best.
  const { description } = await readConversation(found).catch((error: unknown) => {
    if (error instanceof ProviderError) return { description: '' }
    throw error
  })
  const claimed = await claim(auth, found, changesHash(changes), again)
  if (claimed) {
    const { files, truncated, headSha } = changes
    const { number, title, sourceBranch, targetBranch } = pull
    const work = write(claimed, headSha, { repository: name, number, title, description, sourceBranch, targetBranch, files, truncated })
      .catch((error: unknown) => console.error('Saving how a guide went failed:', error))
      .finally(() => underWay.delete(work))
    underWay.add(work)
  }
  return showGuide(found, changes)
}
