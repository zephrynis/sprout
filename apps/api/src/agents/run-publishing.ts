/**
 * Publishing for a run: takes what its agent asks for, has `publishing.ts` decide, and keeps the
 * records that the decision depends on. See docs/agents-publishing.md.
 *
 * The worker calls this under its claim, for one request at a time. It can end at any moment, and so:
 *
 * - A push is saved as `started` before the runner hears of it. Nothing else can be published until it
 *   is known how that ended.
 * - Whoever looks at the run next asks the runner about it, which never pushes a request twice.
 * - The agent gets its answer last. A request without one is taken up again from what is saved.
 */
import { and, asc, eq, inArray, sql } from 'drizzle-orm'
import { type Auth, requireSession } from '../auth.ts'
import { actAs, actForRun } from '../connections/actor.ts'
import { ProviderError } from '../connections/client.ts'
import type { RepoRef } from '../connections/code-host.ts'
import { loadConnection } from '../connections/credentials.ts'
import type { Transaction } from '../connections/lock.ts'
import type { PublishingHost } from '../connections/providers/github-publishing.ts'
import { findProvider } from '../connections/registry.ts'
import { asApiError } from '../connections/service.ts'
import { db } from '../db/client.ts'
import { agentRunBranches, agentRunPushes, agentRunRepositories, agentRuns, agentSettings } from '../db/schema.ts'
import { ApiError, notFound } from '../http.ts'
import { findRepository } from '../pulls/repositories.ts'
import { type Claimed, ClaimLost, type Run, mine, save, whileMine } from './claim.ts'
import { answerAboutIssue } from './issue-requests.ts'
import { handleOpen, isThere, openedAs } from './opening.ts'
import { isProven } from './provider-trial.ts'
import {
  type AllowedPush,
  type PublishRequest,
  type PublishSteps,
  PublishRefusal,
  type PushResult,
  type RunFacts,
  committerEmail,
  publish,
  pushedOnly,
  settlePush,
  unclearMessage,
} from './publishing.ts'
import { withPushToken } from './push-token.ts'
import { type AgentRequest, RunnerRefusal, type StageStatus, runner } from './runner.ts'
import { isActive, problemWith } from './runs.ts'

type PushRow = typeof agentRunPushes.$inferSelect
type Database = typeof db | Transaction

/** The most warnings kept of one run. The first ones say what went wrong first. */
const MAX_WARNINGS = 50

const notOpened = (repository: string) => `This run cannot publish to ${repository}, because it has not opened it.`

/** While a run has one of these, it can publish nothing else. */
const UNCLEAR = ['started', 'unknown']

const pushesOf = (database: Database, runId: string, ...results: string[]) =>
  database
    .select()
    .from(agentRunPushes)
    .where(and(eq(agentRunPushes.runId, runId), inArray(agentRunPushes.result, results)))
    .orderBy(asc(agentRunPushes.createdAt), asc(agentRunPushes.id))

/**
 * What the agent needs to be able to publish, or null if this run cannot. Its commits have to come from
 * the address that is fixed here, whatever the starter's account is called later.
 */
export async function preparePublishing(run: Claimed, proven?: readonly string[]) {
  const loaded = run.connectionId ? await loadConnection(run.connectionId) : null
  if (!loaded?.connection.accountId || !loaded.connection.accountName) return null
  const { connection, integration, provider } = loaded
  if (!provider.code?.publishing || !isProven(integration.baseUrl, proven)) return null
  // As read when the run began. It is read again for every request. One that opens repositories itself may find a public one.
  const opened = await db.select({ visibility: agentRunRepositories.visibility, canPublish: agentRunRepositories.canPublish }).from(agentRunRepositories).where(eq(agentRunRepositories.runId, run.id))
  if (!run.offered.some((one) => one.canPublish) && !opened.some(({ visibility, canPublish }) => canPublish && visibility === 'public')) return null
  const email = run.committerEmail ?? committerEmail({ id: connection.accountId!, name: connection.accountName! }, integration.baseUrl)
  if (!run.committerEmail) await save(run, { committerEmail: email })
  return { prefix: run.branchPrefix, committerEmail: email }
}

// ---------------------------------------------------------------------------
// What is known

/** Read anew each time, because people can change all of it while a request is handled. */
async function factsOf(run: Claimed, repository: string): Promise<RunFacts> {
  const [now] = await db.select().from(agentRuns).where(mine(run))
  if (!now) throw new ClaimLost()
  const opened = await openedAs(db, run.id, repository)
  if (!opened || !isThere(opened)) throw new PublishRefusal(notOpened(repository))
  if (opened.visibility !== 'public') {
    throw new PublishRefusal(`${opened.name} was not public when this run opened it, or GitHub did not say that it was. Agents publish only to public repositories.`)
  }
  if (opened.access !== 'write') throw new PublishRefusal(`The person who started this run could only read ${opened.name} when it was opened, so nothing can be published there.`)
  if (!opened.canPublish || (now.offered.length && !now.offered.some((one) => one.id === opened.repositoryId && one.name === opened.name && one.canWrite && one.canPublish))) {
    throw new PublishRefusal(`This run was not authorized to publish to ${opened.name}.`)
  }
  if (!now.committerEmail) throw new PublishRefusal('This run cannot publish.')
  const [problem, [settings], branches, unclear] = await Promise.all([
    problemWith(db, { workspaceId: now.workspaceId, userId: now.starterId, issueKey: now.issueKey }, [opened.repositoryId]),
    db.select().from(agentSettings).where(eq(agentSettings.workspaceId, now.workspaceId)),
    db.select().from(agentRunBranches).where(eq(agentRunBranches.runRepositoryId, opened.id)).orderBy(asc(agentRunBranches.createdAt), asc(agentRunBranches.id)),
    pushesOf(db, run.id, ...UNCLEAR),
  ])
  const byId = new Map(branches.map((branch) => [branch.id, branch]))
  /** One that was taken over can be gone since. Then what was on top of it counts as on top of what is below it. */
  const belowOf = (parentId: string | null): string | null => {
    const parent = parentId ? byId.get(parentId) : undefined
    return !parent ? null : parent.pushedSha !== null ? parent.name : belowOf(parent.parentId)
  }
  const followed = now.followsPullNumber === null ? undefined : branches.find(({ takenOver, pullRequestNumber }) => takenOver && pullRequestNumber === now.followsPullNumber)
  if (now.followsPullNumber !== null && !followed) throw new PublishRefusal('This run cannot publish.')
  return {
    isActive: isActive(now) && !now.stopRequestedAt && (!now.pushUntil || now.pushUntil > new Date()),
    isPermitted: problem === null,
    hasUnclearPush: unclear.length > 0,
    isRepositoryAllowed: opened.access === 'write',
    repository: opened.name,
    prefix: now.branchPrefix,
    startingBranch: opened.baseBranch,
    startingCommit: opened.baseSha!,
    openedPrivate: now.openedPrivateAt !== null,
    allowPrivateToPublic: settings?.allowPrivateToPublic ?? false,
    allowWorkflowChanges: settings?.allowWorkflowChanges ?? false,
    committerEmail: now.committerEmail,
    branches: branches.flatMap(({ name, parentId, pushedSha, changedByOthers, takenOver, pullRequestNumber, pullAttempt }) =>
      pushedSha === null ? [] : [{ name, below: belowOf(parentId), commit: pushedSha, changedByOthers, takenOver, pullNumber: pullRequestNumber, pullAttempt }],
    ),
    continues: followed ? { branch: followed.name, pullNumber: followed.pullRequestNumber! } : null,
  }
}

/** How a request ended before. One that turned out never to have begun does not count. */
async function earlierResult(run: Run, requestId: string): Promise<PushResult | null> {
  const rows = (await pushesOf(db, run.id, 'done', 'refused', 'unknown')).filter(({ publishRequestId }) => publishRequestId === requestId)
  if (rows.length === 0) return null
  if (rows.some(({ result }) => result === 'unknown')) return { result: 'unknown' }
  if (rows[0].result === 'refused') return { result: 'refused', reason: rows[0].reason ?? '' }
  return { result: 'pushed', branches: rows.map((row) => ({ name: row.branchName, before: row.beforeSha, after: row.afterSha!, rewritten: row.rewritten })) }
}

// ---------------------------------------------------------------------------
// What is saved

/** The run's branches as they are from now on, with which one is on top of which. */
async function saveBranches(tx: Transaction, runRepositoryId: string, branches: { name: string; commit: string; below: string | null; changedByOthers?: true }[]) {
  for (const { name, commit, changedByOthers } of branches) {
    await tx
      .insert(agentRunBranches)
      .values({ runRepositoryId, name, pushedSha: commit, changedByOthers })
      .onConflictDoUpdate({ target: [agentRunBranches.runRepositoryId, agentRunBranches.name], set: { pushedSha: commit, changedByOthers } })
  }
  const all = await tx.select({ id: agentRunBranches.id, name: agentRunBranches.name }).from(agentRunBranches).where(eq(agentRunBranches.runRepositoryId, runRepositoryId))
  const idOf = new Map(all.map(({ id, name }) => [name, id]))
  for (const { name, below } of branches) {
    await tx
      .update(agentRunBranches)
      .set({ parentId: below === null ? null : (idOf.get(below) ?? null) })
      .where(eq(agentRunBranches.id, idOf.get(name)!))
  }
  return idOf
}

/** Everything the `started` rows of a request become once it is known how the push ended. */
async function saveResult(run: Claimed, requestId: string, result: PushResult | { result: 'failed'; reason: string }) {
  await whileMine(run, async (tx) => {
    const rows = (await pushesOf(tx, run.id, 'started')).filter(({ publishRequestId }) => publishRequestId === requestId)
    const change = (row: PushRow, changes: Partial<PushRow>) => tx.update(agentRunPushes).set(changes).where(eq(agentRunPushes.id, row.id))
    if (result.result !== 'pushed') {
      const reason = 'reason' in result ? result.reason : null
      for (const row of rows) await change(row, { result: result.result, reason })
      return
    }
    // Its branches are all in one repository, whose name was saved before the push.
    const opened = await openedAs(tx, run.id, rows[0]?.repositoryName ?? '')
    const pushed = result.branches.flatMap((branch) => {
      const row = rows.find(({ branchName }) => branchName === branch.name)
      return row ? [{ ...branch, row }] : []
    })
    if (!opened || pushed.length !== rows.length) throw new Error('The runner pushed something else than was saved.')
    const idOf = await saveBranches(tx, opened.id, pushed.map(({ name, after, row }) => ({ name, commit: after, below: row.below })))
    for (const { name, after, rewritten, row } of pushed) await change(row, { result: 'done', afterSha: after, rewritten, branchId: idOf.get(name) })
  })
}

async function warn(run: Claimed, warnings: string[]) {
  const all = [...new Set([...run.warnings, ...warnings])].slice(0, MAX_WARNINGS)
  if (all.length > run.warnings.length) await save(run, { warnings: all })
}

// ---------------------------------------------------------------------------
// Pushes whose end nobody saved

/** Looks at the branches as the starter. If that is not possible, it stays unknown. */
async function lookAtBranches(run: Run, rows: PushRow[]): Promise<PushResult> {
  const branches = rows.map(({ branchName, beforeSha }) => ({ name: branchName, expected: beforeSha }))
  try {
    return await actForRun(run.id, rows[0].repositoryName, (actor, { provider }, repo) =>
      settlePush(provider.code!.publishing!, actor, repo, { branches: branches as AllowedPush['branches'] }),
    )
  } catch (error) {
    if (error instanceof ProviderError || error instanceof ApiError) return { result: 'unknown' }
    throw error
  }
}

/**
 * Finds out how a push ended that was `started` by an instance that is gone, or whose answer was lost.
 * Also after the run was stopped, because what arrived is there all the same.
 */
export async function finishStarted(run: Claimed) {
  const started = await pushesOf(db, run.id, 'started')
  for (const requestId of new Set(started.map(({ publishRequestId }) => publishRequestId))) {
    const rows = started.filter(({ publishRequestId }) => publishRequestId === requestId)
    let result = await runner.published(run.id, requestId).catch((error: unknown): PushResult => {
      // The runner has lost the run, and with it what became of this.
      if (error instanceof RunnerRefusal) return { result: 'unknown' }
      throw error
    })
    // Then the request can be decided on anew: what held when it was allowed may not hold any more.
    if (!result) {
      await saveResult(run, requestId, { result: 'failed', reason: 'The push was never begun.' })
      continue
    }
    if (result.result === 'unknown') result = await lookAtBranches(run, rows)
    await saveResult(run, requestId, result)
    if (result.result === 'unknown') await warn(run, [unclearMessage])
    if (result.result === 'pushed') await warnIfStopped(run, rows.map(({ branchName }) => branchName))
  }
}

/** For when the run ends and the runner could not be asked. */
export async function giveUpStarted(run: Claimed) {
  const given = await whileMine(run, (tx) =>
    tx
      .update(agentRunPushes)
      .set({ result: 'unknown' })
      .where(and(eq(agentRunPushes.runId, run.id), eq(agentRunPushes.result, 'started')))
      .returning({ id: agentRunPushes.id }),
  )
  if (given.length > 0) await warn(run, [unclearMessage])
}

async function warnIfStopped(run: Claimed, branches: string[]) {
  const [now] = await db.select({ stopRequestedAt: agentRuns.stopRequestedAt }).from(agentRuns).where(mine(run))
  if (now?.stopRequestedAt) await warn(run, [`A push to ${branches.join(' and ')} was already under way when the run was stopped, and it arrived.`])
}

// ---------------------------------------------------------------------------
// Requests of the agent

/** Handles the oldest request that has no answer yet, if there is one. `proven` is only for tests. */
export async function handleRequest(run: Claimed, fetch: StageStatus, proven?: readonly string[]) {
  const [request] = await runner.requests(run.id)
  if (!request) return
  if (request.kind === 'comment' || request.kind === 'read_comments' || request.kind === 'set_status') {
    return runner.answer(run.id, request.id, await answerAboutIssue(run, request))
  }
  // One at a time and under the claim, like a push. So a push to a public repository is over before a private one is
  // opened, and whatever comes after that sees the mark.
  if (request.kind === 'open') return handleOpen(run, request, fetch)
  if (request.kind !== 'publish') return runner.answer(run.id, request.id, { ok: false, message: 'This is not possible yet.' })
  const earlier = await earlierResult(run, request.id)
  const { answer, warnings } = await publishAs(run, request, earlier, proven)
  await warn(run, warnings)
  if (answer.ok) await warnIfStopped(run, request.branches.map(({ name }) => name))
  // Last. Until the runner has it, all of this is done again, from what was saved.
  await runner.answer(run.id, request.id, answer)
}

async function publishAs(run: Claimed, request: Extract<AgentRequest, { kind: 'publish' }>, earlier: PushResult | null, proven?: readonly string[]) {
  try {
    if (!(await openedAs(db, run.id, request.repository))) throw new ApiError(403, 'not_opened', notOpened(request.repository))
    return await actForRun(run.id, request.repository, (actor, loaded, repo) => {
      const host = loaded.provider.code?.publishing
      if (!host) throw new ApiError(403, 'not_supported', 'Agents cannot publish to this code host yet.')
      const withToken: PublishSteps['withToken'] = (workflows, use) => withPushToken(loaded, repo, { workflows }, use, proven)
      return publish({ host, actor, repo, withToken, proven, ...recordsOf(run, request) }, request, earlier)
    })
  } catch (error) {
    // The account cannot be used, or the run was stopped just now.
    if (!(error instanceof ProviderError) && !(error instanceof ApiError && error.status === 403)) throw error
    // Then the runner has to be asked first.
    if ((await pushesOf(db, run.id, 'started')).length > 0) throw error
    const saved = await earlierResult(run, request.id)
    // The commits are there, and only the pull requests are missing.
    if (saved?.result === 'pushed') {
      const answer = pushedOnly(error.message)
      return { answer, warnings: [answer.message] }
    }
    if (!saved) await saveRefusal(run, request, error.message, [])
    return { answer: { ok: false, message: error.message }, warnings: [] }
  }
}

/** Also for whoever runs Sprout: the run's page shows it to its starter and the workspace's owners only. */
const logRefusal = (run: Run, reason: string) => console.warn(`Run ${run.id} could not publish: ${reason}`)

/** A request that never got as far as a push. */
async function saveRefusal(run: Claimed, request: AgentRequest & PublishRequest, reason: string, changed: string[]) {
  logRefusal(run, reason)
  await whileMine(run, async (tx) => {
    const opened = await openedAs(tx, run.id, request.repository)
    await tx.insert(agentRunPushes).values(
      request.branches.map(({ name, commit }) => ({
        ...{ runId: run.id, repositoryName: request.repository, branchName: name, publishRequestId: request.id },
        ...{ afterSha: commit, result: 'refused', reason },
      })),
    )
    if (!opened || changed.length === 0) return
    await tx
      .update(agentRunBranches)
      .set({ changedByOthers: true })
      .where(and(eq(agentRunBranches.runRepositoryId, opened.id), inArray(agentRunBranches.name, changed)))
  })
}

/** The part of `PublishSteps` that is about this run's records and the runner. */
function recordsOf(run: Claimed, request: AgentRequest & PublishRequest): Omit<PublishSteps, 'host' | 'actor' | 'repo' | 'withToken' | 'proven'> {
  const changeBranch = (name: string, changes: Partial<typeof agentRunBranches.$inferInsert>) =>
    whileMine(run, async (tx) => {
      const opened = await openedAs(tx, run.id, request.repository)
      const [changed] = await tx
        .update(agentRunBranches)
        .set(changes)
        .where(and(eq(agentRunBranches.runRepositoryId, opened!.id), eq(agentRunBranches.name, name)))
        .returning({ id: agentRunBranches.id })
      if (!changed) throw new Error('This is not a branch of the run.')
    })
  return {
    facts: () => factsOf(run, request.repository),
    started: (allowed, layers) =>
      whileMine(run, async (tx, now) => {
        // Locked, so a stop comes either before this and is seen, or after it. Then `push` looks once more.
        if (!isActive(now) || now.stopRequestedAt) throw new PublishRefusal('This run has ended, so nothing more can be published.')
        if ((await pushesOf(tx, run.id, ...UNCLEAR)).length > 0) throw new PublishRefusal(unclearMessage)
        await tx.insert(agentRunPushes).values(
          allowed.branches.map(({ name, commit, expected }) => ({
            ...{ runId: run.id, repositoryName: allowed.repository, branchName: name, publishRequestId: request.id },
            ...{ beforeSha: expected, afterSha: commit, below: layers.get(name) ?? null, result: 'started' },
          })),
        )
      }),
    async push(allowed) {
      // Someone can have stopped the run since `started`, or another instance taken it over, which then
      // decides anew. After this only the runner can refuse: it does once it has heard of a stop, and it
      // pushes a request once, whoever sends it.
      const [now] = await db.select().from(agentRuns).where(mine(run))
      if (!now) throw new ClaimLost()
      if (!isActive(now) || now.stopRequestedAt) return { result: 'refused', reason: 'This run was stopped.' }
      try {
        return await runner.publish(run.id, request.id, allowed)
      } catch (error) {
        if (!(error instanceof RunnerRefusal)) throw error
        // The runner no longer has the run, or never had the request. If it had, nobody can say what became of it.
        if (error.code === 'not_found') return { result: 'unknown' }
        // All others come before anything is sent.
        return { result: 'refused', reason: error.code === 'stopped' ? 'This run was stopped.' : 'The runner did not accept this, so nothing was sent.' }
      }
    },
    pushed: (branches) => saveResult(run, request.id, { result: 'pushed', branches }),
    async refused(reason, changed, endsPush) {
      if (!endsPush) return saveRefusal(run, request, reason, changed)
      logRefusal(run, reason)
      await saveResult(run, request.id, { result: 'refused', reason })
    },
    unclear: () => saveResult(run, request.id, { result: 'unknown' }),
    pullStarting: (name, attempt) => changeBranch(name, { pullAttempt: attempt }),
    pullOpened: (name, number) => changeBranch(name, { pullRequestNumber: number }),
  }
}

// ---------------------------------------------------------------------------
// Settling by a person

export const hasUnclearPush = async (runId: string) => (await pushesOf(db, runId, 'unknown')).length > 0

export interface Settling {
  /** Of the push that was shown. */
  id: string
  /** Whether the branches, as they are now, are this run's work. */
  isOurs: boolean
  /** Where each branch was when the person looked. */
  branches: { name: string; commit: string | null }[]
}

/** Reads the branches as the person who asks, so that they learn nothing they could not see at the code host. */
async function readUnclear(auth: Auth, run: Run) {
  requireSession(auth)
  const rows = await pushesOf(db, run.id, 'unknown')
  const opened = rows.length > 0 ? await openedAs(db, run.id, rows[0].repositoryName) : null
  if (!opened) throw new ApiError(404, 'nothing_unclear', 'It is known how every push of this run ended.')
  if (!opened.repositoryId) throw notFound('Repository')
  const { repository, integration } = await findRepository(auth, opened.repositoryId)
  const host: PublishingHost | undefined = findProvider(integration.provider).code?.publishing
  if (!host) throw notFound('Repository')
  const repo: RepoRef = repository
  const { canWrite, now } = await actAs(auth, integration, repository.id, async (actor) => ({
    canWrite: (await host.repository(actor, repo)).canWrite,
    now: await Promise.all(rows.map(({ branchName }) => host.branchCommit(actor, repo, branchName))),
  })).catch(asApiError)
  const all = rows.map((row, i) => ({ ...row, now: now[i] }))
  return { opened, repository, canWrite, rows: all.sort((a, b) => (a.branchName < b.branchName ? -1 : 1)) }
}

/** What a person needs to see to tell whether the branches are the run's. */
export async function showUnclear(auth: Auth, run: Run) {
  const { rows, repository, canWrite } = await readUnclear(auth, run)
  return {
    id: rows[0].publishRequestId,
    repository: repository.name,
    canSettle: canWrite,
    /** `before`: where the run had left it. `pushed`: where the push was to move it. `now`: where it is. Null: there is none. */
    branches: rows.map(({ branchName, beforeSha, afterSha, now }) => ({ name: branchName, before: beforeSha, pushed: afterSha, now })),
  }
}

/**
 * Lets a run publish again after a push of which nobody knows how it ended. A person says whether the
 * branches are the run's, about exactly what they were shown.
 *
 * - They are: the run goes on from where they are now. They count as changed by others, so it can add
 *   to them and never rewrite them.
 * - They are not: new branches stay someone else's. One the run had before stays at the commit it had
 *   then, and has to be synced if it has moved.
 */
export async function settleUnclear(auth: Auth, run: Run, { id, isOurs, branches }: Settling) {
  const { opened, rows, canWrite, repository } = await readUnclear(auth, run)
  if (!canWrite) throw new ApiError(403, 'read_only', `Your account cannot change ${repository.name}.`)
  const seen = new Map(branches.map(({ name, commit }) => [name, commit]))
  const isSame = rows[0].publishRequestId === id && seen.size === rows.length && rows.every(({ branchName, now }) => seen.has(branchName) && seen.get(branchName) === now)
  if (!isSame) throw new ApiError(409, 'branches_changed', 'The branches have changed since you looked at them. Look again.')
  const missing = rows.find(({ now }) => now === null)
  if (isOurs && missing) throw new ApiError(409, 'no_such_branch', `There is no branch ${missing.branchName}, so it cannot be this run's.`)

  await db.transaction(async (tx) => {
    // The worker takes the same lock before it saves anything about a push.
    const [locked] = await tx.select({ id: agentRuns.id }).from(agentRuns).where(eq(agentRuns.id, run.id)).for('update')
    const settled = locked
      ? await tx
          .update(agentRunPushes)
          .set({
            ...{ result: isOurs ? 'done' : 'failed', settledById: auth.user.id, settledAt: sql`now()` },
            reason: isOurs ? 'A person confirmed that these branches are from this run.' : 'A person said that these branches are not from this run.',
          })
          .where(and(eq(agentRunPushes.runId, run.id), eq(agentRunPushes.publishRequestId, id), eq(agentRunPushes.result, 'unknown')))
          .returning({ id: agentRunPushes.id })
      : []
    if (settled.length !== rows.length) throw new ApiError(409, 'already_settled', 'Someone else has settled this in the meantime.')
    if (isOurs) {
      const idOf = await saveBranches(tx, opened.id, rows.map(({ branchName, below, now }) => ({ name: branchName, commit: now!, below, changedByOthers: true })))
      for (const row of rows) await tx.update(agentRunPushes).set({ afterSha: row.now, branchId: idOf.get(row.branchName) }).where(eq(agentRunPushes.id, row.id))
      return
    }
    const known = await tx.select().from(agentRunBranches).where(eq(agentRunBranches.runRepositoryId, opened.id))
    const moved = known.filter(({ name, pushedSha }) => rows.some((row) => row.branchName === name && row.now !== pushedSha)).map((branch) => branch.id)
    if (moved.length > 0) await tx.update(agentRunBranches).set({ changedByOthers: true }).where(inArray(agentRunBranches.id, moved))
  })
}
