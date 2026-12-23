/**
 * Works through the list of what to read, and adds repositories to it that have not been looked at
 * for a while. Every API instance runs one: claiming a job keeps two from doing the same work.
 *
 * Claiming moves a job's time two minutes ahead, so if this instance stops halfway the job comes
 * up again. It is only removed if its time is still the one claimed: an event that arrives during
 * the work changes it, and the job is done once more.
 */
import { and, asc, eq, lt, lte, ne, notInArray, sql } from 'drizzle-orm'
import { ProviderError } from '../connections/client.ts'
import { integrationsEnabled } from '../connections/credentials.ts'
import { db } from '../db/client.ts'
import { connections, integrations, pullRequestActions, repositories, syncJobs } from '../db/schema.ts'
import { WHOLE, enqueue } from './queue.ts'
import { loadRepository, syncPullRequest, syncRepository } from './sync.ts'

const SECOND = 1000
const MINUTE = 60 * SECOND
const HOUR = 60 * MINUTE
const DAY = 24 * HOUR

const LOOK_EVERY = 2 * SECOND
const CLAIM_FOR = 2 * MINUTE
const CONNECTIONS_AT_ONCE = 4
const MAX_ATTEMPTS = 6
/** Without events, a repository is polled this often, and less often when there are many. */
const POLL_EVERY = 2 * MINUTE
const POLL_MANY_EVERY = 10 * MINUTE
const MANY = 20
/** With events, only to catch up on any that were lost: GitHub does not send them again. */
const POLL_WITH_EVENTS_EVERY = 30 * MINUTE
/** Actions are kept this long, for looking back at who did what. */
const KEEP_ACTIONS = 90 * DAY

/** Connections being used now, and those whose host asked for a pause. */
const busy = new Set<string>()
const pausedUntil = new Map<string, Date>()

/** Adds every repository that is due to the list. */
export async function enqueueDue(now = new Date()) {
  if (!integrationsEnabled()) return
  await db.transaction(async (tx) => {
    const due = await tx
      .select({ id: repositories.id, connectionId: repositories.connectionId, lastEventAt: repositories.lastEventAt })
      .from(repositories)
      .innerJoin(connections, eq(connections.id, repositories.connectionId))
      .innerJoin(integrations, eq(integrations.id, repositories.integrationId))
      .where(and(lte(repositories.nextSyncAt, now), eq(integrations.enabled, true), ne(connections.status, 'expired')))
      .limit(200)
      // Another instance may be doing the same.
      .for('update', { of: repositories, skipLocked: true })
    const hasEvents = ({ lastEventAt }: { lastEventAt: Date | null }) => lastEventAt !== null && lastEventAt.getTime() > now.getTime() - DAY
    for (const repository of due) {
      let wait = POLL_WITH_EVENTS_EVERY
      if (!hasEvents(repository)) {
        const quiet = await tx.$count(
          repositories,
          and(
            eq(repositories.connectionId, repository.connectionId),
            sql`coalesce(${repositories.lastEventAt}, 'epoch') <= ${new Date(now.getTime() - DAY)}`,
          ),
        )
        wait = quiet > MANY ? POLL_MANY_EVERY : POLL_EVERY
      }
      await tx.update(repositories).set({ nextSyncAt: new Date(now.getTime() + wait) }).where(eq(repositories.id, repository.id))
      await enqueue(tx, repository.id, [WHOLE])
    }
  })
}

type Job = typeof syncJobs.$inferSelect & { connectionId: string }

/** Takes the job that has waited longest, skipping connections that are busy or paused. */
async function claim(due: Date): Promise<Job | null> {
  const now = new Date()
  for (const [id, until] of pausedUntil) if (until <= now) pausedUntil.delete(id)
  const skip = [...busy, ...pausedUntil.keys()]
  return db.transaction(async (tx) => {
    const [next] = await tx
      .select({ repositoryId: syncJobs.repositoryId, number: syncJobs.number, attempts: syncJobs.attempts, connectionId: repositories.connectionId })
      .from(syncJobs)
      .innerJoin(repositories, eq(repositories.id, syncJobs.repositoryId))
      .innerJoin(connections, eq(connections.id, repositories.connectionId))
      .innerJoin(integrations, eq(integrations.id, repositories.integrationId))
      .where(
        and(
          lte(syncJobs.runAt, due),
          eq(integrations.enabled, true),
          ne(connections.status, 'expired'),
          skip.length > 0 ? notInArray(repositories.connectionId, skip) : undefined,
        ),
      )
      .orderBy(asc(syncJobs.runAt), asc(syncJobs.number))
      .limit(1)
      .for('update', { of: syncJobs, skipLocked: true })
    if (!next) return null
    // In whole milliseconds, like every time set here, so it can be compared exactly afterwards.
    const runAt = new Date(Math.max(Date.now(), due.getTime()) + CLAIM_FOR)
    const attempts = next.attempts + 1
    await tx
      .update(syncJobs)
      .set({ runAt, attempts })
      .where(and(eq(syncJobs.repositoryId, next.repositoryId), eq(syncJobs.number, next.number)))
    return { ...next, runAt, attempts }
  })
}

const claimed = ({ repositoryId, number, runAt }: Job) =>
  and(eq(syncJobs.repositoryId, repositoryId), eq(syncJobs.number, number), eq(syncJobs.runAt, runAt))

async function work(job: Job) {
  try {
    const repository = await loadRepository(job.repositoryId)
    if (!repository) return
    if (job.number === WHOLE) await syncRepository(repository)
    else await syncPullRequest(repository, job.number)
    await db.delete(syncJobs).where(claimed(job))
  } catch (error) {
    await failed(job, error)
  }
}

async function failed(job: Job, error: unknown) {
  const known = error instanceof ProviderError ? error : null
  if (!known) console.error(`Reading ${job.repositoryId} #${job.number} failed:`, error)
  if (job.number === WHOLE) {
    const message = known?.message ?? 'Something went wrong while reading this repository.'
    await db.update(repositories).set({ error: message, errorAt: new Date() }).where(eq(repositories.id, job.repositoryId))
  }
  if (known?.retryAt) {
    pausedUntil.set(job.connectionId, known.retryAt)
    // Waiting is not the job's fault, so it does not count as an attempt.
    await db.update(syncJobs).set({ runAt: known.retryAt, attempts: job.attempts - 1 }).where(claimed(job))
    return
  }
  // A clear no will not change by asking again, and repositories come up again by themselves.
  if (known?.isAnswer || known?.kind === 'rejected' || job.attempts >= MAX_ATTEMPTS) {
    await db.delete(syncJobs).where(claimed(job))
    return
  }
  const wait = Math.min(30 * SECOND * 2 ** (job.attempts - 1), HOUR)
  await db.update(syncJobs).set({ runAt: new Date(Date.now() + wait) }).where(claimed(job))
}

/**
 * Does everything that is due, a few connections at a time and one job at a time for each.
 * Resolves when nothing is left.
 */
export async function runJobs({ due = () => new Date() }: { due?: () => Date } = {}) {
  const running = new Set<Promise<void>>()
  for (;;) {
    const job = busy.size < CONNECTIONS_AT_ONCE ? await claim(due()) : null
    if (job) {
      busy.add(job.connectionId)
      const task: Promise<void> = work(job).finally(() => {
        busy.delete(job.connectionId)
        running.delete(task)
      })
      running.add(task)
    } else if (running.size > 0) {
      // Not only until one of them ends: a slow host must not hold up what has since come in for others.
      await Promise.race([...running, new Promise((resolve) => setTimeout(resolve, SECOND).unref())])
    } else return
  }
}

/** Forgets that a host asked for a pause, for tests. */
export const forgetPauses = () => pausedUntil.clear()

export function startWorker() {
  let isRunning = false
  let cleanedAt = 0
  async function look() {
    if (isRunning) return
    isRunning = true
    try {
      if (cleanedAt < Date.now() - HOUR) {
        cleanedAt = Date.now()
        await db.delete(pullRequestActions).where(lt(pullRequestActions.createdAt, new Date(Date.now() - KEEP_ACTIONS)))
      }
      await runJobs()
    } finally {
      isRunning = false
    }
  }
  const run = () => void enqueueDue().then(look).catch((error: unknown) => console.error('Reading pull requests failed:', error))
  run()
  setInterval(run, LOOK_EVERY).unref()
}
