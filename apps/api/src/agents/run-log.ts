/**
 * Reading a run's log. It can quote private code, so it takes more than seeing the run: only its
 * starter and the workspace's owners may, and only while the code host lets them read every
 * repository the run opened. See docs/agents-design.md, section 7.
 */
import { createHash } from 'node:crypto'
import { and, asc, eq, gt } from 'drizzle-orm'
import type { Auth } from '../auth.ts'
import { actAs, actingAccounts } from '../connections/actor.ts'
import { ProviderError } from '../connections/client.ts'
import { findProvider } from '../connections/registry.ts'
import { db } from '../db/client.ts'
import { agentRunBranches, agentRunEvents, agentRunPushes, agentRunRepositories, agentRuns, type integrations, connections } from '../db/schema.ts'
import { ApiError } from '../http.ts'
import { findRepository } from '../pulls/repositories.ts'
import { isThere } from './opening.ts'
import { findRun, isActive, mayManage } from './runs.ts'

/** The most entries in one answer. */
const PAGE = 500

/**
 * The page asks every 2 seconds, which is too often to ask the host each time. A yes holds this long,
 * so losing access at the host takes effect within it. A no is never kept.
 *
 * It is only about the account that was asked: see `askedWith`. Disconnecting it or using another one
 * takes effect at once.
 */
const YES_HOLDS = 30_000
const readable = new Map<string, number>()

/** Lets tests take access away and see it at once. */
export const accessForTests = { forget: () => readable.clear() }

type Hidden = { reason: 'member' | 'account' | 'no_access'; message: string }

const noAccess: Hidden = {
  reason: 'no_access',
  message: 'It can quote code from a repository that your account at the code host can’t read. Being an owner of the workspace is not enough.',
}

/**
 * The connection the host would be asked with now, and its credentials, as one value that no other has.
 * Null if there is none that can be used, so that nothing from before counts.
 */
async function askedWith(auth: Auth, integration: typeof integrations.$inferSelect, repositoryId: string) {
  const [acting] = await actingAccounts(auth, integration, repositoryId)
  if (!integration.enabled || !acting || acting.isExpired || acting.isIdentityOnly) return null
  const [connection] = await db.select({ secrets: connections.secrets }).from(connections).where(eq(connections.id, acting.connectionId))
  if (!connection?.secrets) return null
  // A renewed token only means asking once more.
  return `${acting.connectionId}:${createHash('sha256').update(connection.secrets).digest('hex')}`
}

async function whyHidden(auth: Auth, opened: (typeof agentRunRepositories.$inferSelect)[]): Promise<Hidden | null> {
  const now = Date.now()
  for (const [key, until] of readable) if (until <= now) readable.delete(key)
  for (const { repositoryId } of opened) {
    if (!repositoryId) {
      return { reason: 'no_access', message: 'It can quote code from a repository that this workspace no longer shows, so Sprout can’t check whether you may read it.' }
    }
    const { repository, integration } = await findRepository(auth, repositoryId)
    const connection = await askedWith(auth, integration, repositoryId)
    const keyFor = (asked: string) => `${auth.user.id}:${auth.workspace.id}:${repositoryId}:${asked}`
    if (connection && readable.has(keyFor(connection))) continue
    const host = findProvider(integration.provider).code?.agents
    if (!host) return noAccess
    try {
      await actAs(auth, integration, repositoryId, (actor) => host.repository(actor, repository))
    } catch (error) {
      if (error instanceof ApiError && error.status === 403) {
        return { reason: 'account', message: `It can quote code, so Sprout has to check that you can read ${repository.name}. ${error.message}` }
      }
      // A clear no. Anything else says nothing about this person, and is shown as what it is.
      if (error instanceof ProviderError && error.isAnswer) return noAccess
      if (error instanceof ProviderError) throw new ApiError(400, 'provider_failed', `Sprout could not check whether you may read this. ${error.message}`)
      throw error
    }
    // Not if it was changed while the host was asked: then it is not known which of them the answer is about.
    if (connection && connection === (await askedWith(auth, integration, repositoryId))) readable.set(keyFor(connection), now + YES_HOLDS)
  }
  return null
}

const eventBody = ({ kind, text }: typeof agentRunEvents.$inferSelect) =>
  kind === 'command'
    ? { kind: 'command' as const, ...(JSON.parse(text) as { command: string; exitCode: number | null; output: string }) }
    : kind === 'files'
      ? { kind: 'files' as const, ...(JSON.parse(text) as { repository: string; files: string[]; total: number }) }
      : { kind: 'message' as const, text }

type Push = typeof agentRunPushes.$inferSelect

/** Branches that were asked for together moved together or not at all, so they are one entry. */
function asRequests(rows: Push[]) {
  const requests = new Map<string, Push[]>()
  for (const row of rows) requests.set(row.publishRequestId, [...(requests.get(row.publishRequestId) ?? []), row])
  return [...requests.values()].map((branches) => {
    // One request can have been tried again after it never began.
    const last = branches.at(-1)!
    return {
      id: last.id,
      result: last.result,
      reason: last.reason,
      repository: last.repositoryName,
      at: last.createdAt,
      branches: branches.filter(({ result }) => result === last.result).map((row) => ({ name: row.branchName, commit: row.afterSha, isRewritten: row.rewritten })),
    }
  })
}

/** Entries after `after`, and everything else about the run that its agent named. */
export async function readLog(auth: Auth, id: string, after: number) {
  const { run, starterName } = await findRun(auth, id)
  if (!mayManage(auth, run)) {
    const message = `It can quote code, so only ${starterName ? `${starterName}, who started it,` : 'whoever started it'} and workspace owners can read it.`
    return { hidden: { reason: 'member', message } satisfies Hidden }
  }
  const readOpened = () => db.select().from(agentRunRepositories).where(eq(agentRunRepositories.runId, id)).orderBy(asc(agentRunRepositories.createdAt))
  const before = await readOpened()
  const hidden = await whyHidden(auth, before)
  if (hidden) return { hidden }

  // Before the entries: once a run has ended, no more of them can come.
  const [now] = await db.select({ state: agentRuns.state }).from(agentRuns).where(eq(agentRuns.id, id))
  const events = await db
    .select()
    .from(agentRunEvents)
    .where(and(eq(agentRunEvents.runId, id), gt(agentRunEvents.sequence, after)))
    .orderBy(asc(agentRunEvents.sequence))
    .limit(PAGE + 1)
  const [pushes, branches] = await Promise.all([
    db.select().from(agentRunPushes).where(eq(agentRunPushes.runId, id)).orderBy(asc(agentRunPushes.createdAt), asc(agentRunPushes.id)),
    db
      .select({ name: agentRunBranches.name, pullNumber: agentRunBranches.pullRequestNumber, repositoryId: agentRunRepositories.repositoryId, startSha: agentRunBranches.startSha })
      .from(agentRunBranches)
      .innerJoin(agentRunRepositories, eq(agentRunRepositories.id, agentRunBranches.runRepositoryId))
      // Without those of an earlier run that it only knows of.
      .where(and(eq(agentRunRepositories.runId, id), run.followsPullNumber === null ? undefined : eq(agentRunBranches.pullRequestNumber, run.followsPullNumber)))
      .orderBy(asc(agentRunBranches.createdAt), asc(agentRunBranches.id)),
  ])
  // What was just read can quote a repository that was opened only after the first question.
  const opened = await readOpened()
  const isNew = ({ id: openedId }: (typeof opened)[number]) => !before.some((one) => one.id === openedId)
  const hiddenNow = await whyHidden(auth, opened.filter(isNew))
  if (hiddenNow) return { hidden: hiddenNow }
  const hasMore = events.length > PAGE
  return {
    hidden: null,
    hasMore,
    isOver: !hasMore && (!now || !isActive(now)),
    events: events.slice(0, PAGE).map((event) => ({ sequence: event.sequence, at: event.createdAt, ...eventBody(event) })),
    pushes: asRequests(pushes),
    branches: branches.map(({ startSha: _, ...branch }) => branch),
    startedFrom: opened.flatMap((one) => {
      if (!isThere(one)) return []
      const { name, baseBranch, baseSha } = one
      // One that goes on with a pull request began at the tip of its branch.
      const [branch, commit] = run.followsPullNumber === null ? [baseBranch, baseSha] : [branches[0]?.name, branches[0]?.startSha]
      return branch && commit ? [{ repository: name, branch, commit, at: run.offered.length ? one.createdAt : null }] : []
    }),
  }
}
