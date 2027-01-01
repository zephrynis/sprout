/**
 * Reviews of pull requests by agents: asking for one, and showing how it stands. A review is a run like any
 * other, with the same queue, limits, log and ways to stop. What it does differently is in `review-run.ts`.
 * See docs/agents-reviews.md.
 */
import { randomUUID } from 'node:crypto'
import { and, asc, desc, eq, isNotNull } from 'drizzle-orm'
import type { Auth } from '../auth.ts'
import { actAs } from '../connections/actor.ts'
import type { Transaction } from '../connections/lock.ts'
import { asApiError } from '../connections/service.ts'
import { db } from '../db/client.ts'
import { agentReviews, agentRunBranches, agentRunRepositories, agentRuns, agentSettings } from '../db/schema.ts'
import { actionsEnabled } from '../pulls/acting.ts'
import { type FoundPull, findPull } from '../pulls/reading.ts'
import type { Run } from './claim.ts'
import type { AgentName } from './programs.ts'
import { runner, runnerInstalled } from './runner.ts'
import { type Choice, type RunAccounts, USUAL_RUN_MS, accountsShown, findByRequest, holdAccounts, isActive, prepareAccounts, refuse, requireRunner, showRun } from './runs.ts'
import { shownToAgents } from './usable.ts'

/** The name under which the runner fetches the commit. It is no branch at the host. */
export const branchFor = (number: number) => `pull/${number}`

interface NewReview extends Pick<Run, 'workspaceId' | 'starterId' | 'connectionId' | 'accountId' | 'accountRevision' | 'agent' | 'model' | 'requestId'> {
  repository: Pick<typeof agentRunRepositories.$inferInsert, 'repositoryId' | 'integrationId' | 'hostId' | 'name' | 'visibility'>
  number: number
  isAutomatic: boolean
  createdAt?: Date
}

/** Puts a review in the queue. Null if another one of this pull request has not ended, or the request was sent before. */
async function queueReview(tx: Transaction, { repository, number, isAutomatic, ...run }: NewReview): Promise<Run | null> {
  const [queued] = await tx
    .insert(agentRuns)
    .values({
      ...run,
      kind: 'review',
      issueKey: `#${number}`,
      // Written once it begins, from the changes as they are then.
      input: '',
      offeredPrivate: repository.visibility !== 'public',
      branchPrefix: `review/${repository.repositoryId}/${number}`,
      // It never has the permission to push.
      pushUntil: new Date(),
    })
    .onConflictDoNothing()
    .returning()
  if (!queued) return null
  await tx.insert(agentRunRepositories).values({ ...repository, runId: queued.id, access: 'read', canPublish: false, baseBranch: branchFor(number) })
  await tx.insert(agentReviews).values({ runId: queued.id, number, isAutomatic })
  return queued
}

// ---------------------------------------------------------------------------
// Asking for one

/** Everything a review needs, checked as the person who asks for it. */
async function prepare(auth: Auth, pullRequestId: string, wanted?: AgentName, shown?: RunAccounts) {
  const found = await findPull(auth, pullRequestId)
  const { pull, repository, integration } = found
  requireRunner(auth)
  const { host, provider, agent, account, acting } = await prepareAccounts(auth, found, { wanted }, shown)
  if (!provider.code?.reviewing) throw refuse('not_supported', `Agents cannot review at ${integration.name} yet.`)
  if (!actionsEnabled(integration)) {
    throw refuse('actions_off', `An administrator has turned off changing pull requests at ${integration.name} from Sprout, and a review is posted there.`)
  }
  if (!isOpen(found)) throw refuse('not_open', 'This pull request is no longer open.')
  // As themselves, so that nobody gets an agent to read what they cannot.
  const seen = await actAs(auth, integration, repository.id, (actor) => host.repository(actor, repository), acting?.connectionId).catch(asApiError)
  return { pull, repository, agent, account, acting, seen }
}

const isOpen = ({ pull }: Pick<FoundPull, 'pull'>) => pull.state === 'open' || pull.state === 'draft'

/** What someone agrees to when they ask for a review. */
export async function previewReview(auth: Auth, pullRequestId: string, wanted?: AgentName) {
  const { agent, account, acting, seen } = await prepare(auth, pullRequestId, wanted)
  void runner.prepare().catch(() => {})
  return {
    repository: seen.name,
    ...(await accountsShown(auth, agent, account, acting)),
    usualMinutes: USUAL_RUN_MS / 60_000,
  }
}

export async function startReview(
  auth: Auth,
  { pullRequestId, requestId, accounts, agent, model }: Choice & { pullRequestId: string; requestId: string; accounts: RunAccounts },
): Promise<Run> {
  const earlier = await findByRequest(auth, requestId)
  if (earlier) return earlier
  const { pull, repository, account, acting, seen } = await prepare(auth, pullRequestId, agent, accounts)
  const run = await db.transaction(async (tx) => {
    await holdAccounts(tx, auth, account, acting)
    return queueReview(tx, {
      ...{ workspaceId: auth.workspace.id, starterId: auth.user.id, connectionId: acting.connectionId, accountId: account.id, accountRevision: account.revision },
      repository: { repositoryId: repository.id, integrationId: repository.integrationId, hostId: repository.hostId, name: seen.name, visibility: seen.visibility },
      ...{ requestId, agent, model, number: pull.number, isAutomatic: false },
    })
  })
  // The other press was a moment faster, or someone else was.
  const existing = run ?? (await findByRequest(auth, requestId))
  if (!existing) throw refuse('already_reviewing', 'An agent is already reviewing this pull request.')
  return existing
}

/**
 * Has the drafts of a run reviewed, in each repository it opened some in. Saved together with the end of the run, so
 * that it happens once. The reviews use the accounts of its starter, so only if they were told that when they started
 * it (see `startRun`), and only while the workspace still wants it. The rest is checked when each begins.
 */
export async function reviewDraftsOf(tx: Transaction, run: Run) {
  if (!run.reviewsDrafts) return
  const [settings] = await tx.select().from(agentSettings).where(eq(agentSettings.workspaceId, run.workspaceId))
  if (!settings?.enabled || !settings.reviewDrafts) return
  const drafts = await tx
    .select({ repository: agentRunRepositories, number: agentRunBranches.pullRequestNumber })
    .from(agentRunBranches)
    .innerJoin(agentRunRepositories, eq(agentRunRepositories.id, agentRunBranches.runRepositoryId))
    .where(and(eq(agentRunRepositories.runId, run.id), isNotNull(agentRunRepositories.repositoryId), isNotNull(agentRunBranches.pullRequestNumber)))
    .orderBy(asc(agentRunBranches.createdAt), asc(agentRunBranches.id))
  const { workspaceId, starterId, connectionId, accountId, accountRevision, agent, model } = run
  const now = Date.now()
  for (const [i, { repository, number }] of drafts.entries()) {
    const { repositoryId, integrationId, hostId, name, visibility } = repository
    await queueReview(tx, {
      ...{ workspaceId, starterId, connectionId, accountId, accountRevision, agent, model, requestId: randomUUID() },
      repository: { repositoryId, integrationId, hostId, name, visibility },
      number: number!,
      isAutomatic: true,
      // In this order, from the bottom of a stack.
      createdAt: new Date(now + i),
    })
  }
}

// ---------------------------------------------------------------------------
// Showing

/** For the page of a pull request: whether an agent can review it, and the latest review by one. */
export async function showForPull(auth: Auth, pullRequestId: string) {
  const found = await findPull(auth, pullRequestId)
  const [settings] = await db.select({ enabled: agentSettings.enabled }).from(agentSettings).where(eq(agentSettings.workspaceId, auth.workspace.id))
  if (!runnerInstalled() || !settings?.enabled) return { canAsk: false, run: null }
  const usable = (await shownToAgents(auth.workspace.id)).find(({ repository }) => repository.id === found.repository.id)
  const [latest] = await db
    .select({ id: agentRuns.id, state: agentRuns.state })
    .from(agentReviews)
    .innerJoin(agentRuns, eq(agentRuns.id, agentReviews.runId))
    .innerJoin(agentRunRepositories, eq(agentRunRepositories.runId, agentReviews.runId))
    .where(and(eq(agentRunRepositories.repositoryId, found.repository.id), eq(agentReviews.number, found.pull.number)))
    .orderBy(desc(agentRuns.createdAt), desc(agentRuns.id))
    .limit(1)
  return {
    canAsk: Boolean(usable?.isUsable) && isOpen(found) && actionsEnabled(found.integration) && !(latest && isActive(latest)),
    run: latest ? await showRun(auth, latest.id) : null,
  }
}
