/**
 * Takes runs from the queue and sees them through: fetch, work, log, end, clear up. See
 * docs/agents-design.md, section 7.
 *
 * Every API instance runs one. Whoever looks at a run claims it for a moment and keeps renewing that,
 * so if this process ends, another goes on half a minute later. Nothing is remembered here: each look
 * asks the runner how things are and takes the next step from there. So every step has to do no harm
 * if it was done before and only the answer was lost.
 */
import { randomUUID } from 'node:crypto'
import { and, asc, eq, inArray, isNotNull, lt, lte, max, notExists, or, sql } from 'drizzle-orm'
import { ProviderError } from '../connections/client.ts'
import type { Transaction } from '../connections/lock.ts'
import { db } from '../db/client.ts'
import { agentAccounts, agentReviews, agentRunBranches, agentRunEvents, agentRunRepositories, agentRuns, agentRunsAtRunner, pullRequestActions, repositories } from '../db/schema.ts'
import { ApiError } from '../http.ts'
import { notifyOfRun } from '../notify.ts'
import { lockHeads } from '../sync/heads.ts'
import { type Claimed, ClaimLost, type Run, mine, mustHoldClaim, save, whileMine } from './claim.ts'
import { textOf } from './log.ts'
import { CannotFetch, readToFetch, tokenToFetch } from './opening.ts'
import { RunProblem } from './problem.ts'
import { beginReview, isPosting, postReview } from './review-run.ts'
import { reviewDraftsOf } from './reviews.ts'
import { finishStarted, giveUpStarted, handleRequest, hasUnclearPush, preparePublishing } from './run-publishing.ts'
import { titleOf } from './programs.ts'
import { RunnerRefusal, type StageEnd, runner, runnerInstalled } from './runner.ts'
import { isActive, problemWith } from './runs.ts'

const SECOND = 1000
const MINUTE = 60 * SECOND
const HOUR = 60 * MINUTE

const LOOK_EVERY = SECOND
const LOOK_AGAIN_AFTER = 2 * SECOND
/** While it is prepared. Its next stage waits for this, and fetching often takes only a moment. */
const LOOK_SOON_AFTER = SECOND / 2
const CLAIM_FOR = 30 * SECOND
const RENEW_EVERY = 10 * SECOND
const RETRY_AFTER = 10 * SECOND
/** The runner or the code host can be away for this long. After that the run is given up. */
const GIVE_UP_AFTER = 15 * MINUTE
/** Working files are kept this long after a failure. */
const KEEP_FILES = 24 * HOUR
const KEEP_LOG = 30 * 24 * HOUR
/** The most answers with events that are read in one look. */
const MAX_READS = 20

/** The installation's limit. One for each person and issue is fixed. */
function runsAtOnce() {
  const value = Number(process.env.SPROUT_AGENTS_AT_ONCE || 2)
  return Number.isInteger(value) && value > 0 ? value : 2
}

/** All the time a run may take went by before its next stage could start. */
class OutOfTime extends Error {}

// ---------------------------------------------------------------------------
// The queue

/** Lets runs start in the order they came, as far as the limits allow. */
export async function admit() {
  await db.transaction(async (tx) => {
    // One at a time, or two instances could each see the last free place.
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext('sprout.agents.admit'))`)
    const active = await tx
      .select({ starterId: agentRuns.starterId, issueId: agentRuns.issueId })
      .from(agentRuns)
      .where(inArray(agentRuns.state, ['preparing', 'working']))
    const waiting = await tx
      .select({ id: agentRuns.id, starterId: agentRuns.starterId, issueId: agentRuns.issueId })
      .from(agentRuns)
      .where(eq(agentRuns.state, 'queued'))
      .orderBy(asc(agentRuns.createdAt), asc(agentRuns.id))
    const workspaceIds: string[] = []
    for (const run of waiting) {
      if (active.length >= runsAtOnce()) break
      const isTaken = active.some(
        ({ starterId, issueId }) => (run.starterId && starterId === run.starterId) || (run.issueId && issueId === run.issueId),
      )
      if (isTaken) continue
      const now = new Date()
      const [started] = await tx
        .update(agentRuns)
        .set({ state: 'preparing', startedAt: now, dueAt: now })
        // Someone may be stopping it right now.
        .where(and(eq(agentRuns.id, run.id), eq(agentRuns.state, 'queued')))
        .returning({ workspaceId: agentRuns.workspaceId })
      if (!started) continue
      workspaceIds.push(started.workspaceId)
      // From here on the runner may hear of it.
      await tx.insert(agentRunsAtRunner).values({ runId: run.id }).onConflictDoNothing()
      active.push(run)
    }
    await lockHeads(tx, workspaceIds)
  })
}

async function claim(): Promise<Claimed | null> {
  const now = new Date()
  const claimId = randomUUID()
  return db.transaction(async (tx) => {
    const [next] = await tx
      .select({ id: agentRuns.id })
      .from(agentRuns)
      .where(
        and(
          lte(agentRuns.dueAt, now),
          or(inArray(agentRuns.state, ['preparing', 'working']), eq(agentRuns.stopPending, true), lte(agentRuns.removeAt, now)),
        ),
      )
      .orderBy(asc(agentRuns.dueAt))
      .limit(1)
      .for('update', { skipLocked: true })
    if (!next) return null
    const [run] = await tx
      .update(agentRuns)
      .set({ claimId, dueAt: new Date(now.getTime() + CLAIM_FOR) })
      .where(eq(agentRuns.id, next.id))
      .returning()
    return { ...run, claimId }
  })
}

/** Looks at one run and does what is next. */
async function look(run: Claimed, proven?: readonly string[]) {
  const renew = setInterval(() => {
    db.update(agentRuns)
      .set({ dueAt: new Date(Date.now() + CLAIM_FOR) })
      .where(mine(run))
      .catch(() => {})
  }, RENEW_EVERY)
  let wait = LOOK_AGAIN_AFTER
  try {
    if (isActive(run)) await advance(run, proven)
    else await clearUp(run)
    if (run.state === 'preparing') wait = LOOK_SOON_AFTER
    if (run.failingSince) await save(run, { failingSince: null })
    // It has just ended and nothing of it is to be kept.
    if (run.removeAt && run.removeAt <= new Date()) wait = 0
  } catch (error) {
    if (error instanceof ClaimLost) return
    wait = RETRY_AFTER
    await failed(run, error).catch((again: unknown) => {
      if (!(again instanceof ClaimLost)) console.error(`Run ${run.id} could not be saved:`, again)
    })
  } finally {
    clearInterval(renew)
    await db
      .update(agentRuns)
      .set({ claimId: null, dueAt: new Date(Date.now() + wait) })
      .where(mine(run))
      .catch(() => {})
  }
}

/** What is left to do at the runner after a run has ended. Tried again until the runner has confirmed it. */
async function clearUp(run: Claimed) {
  if (run.removeAt && run.removeAt <= new Date()) {
    // This stops it, too.
    await remove(run.id)
    await save(run, { removeAt: null, stopPending: false })
  } else if (run.stopPending) await passOnStop(run)
}

/** The runner never starts anything for it again after this, so nothing has to be remembered here either. */
async function remove(id: string) {
  await runner.remove(id)
  await db.delete(agentRunsAtRunner).where(eq(agentRunsAtRunner.runId, id))
}

async function passOnStop(run: Claimed) {
  await runner.stop(run.id)
  await save(run, { stopPending: false })
}

async function failed(run: Claimed, error: unknown) {
  if (isActive(run) && error instanceof OutOfTime) return finish(run, 'timed_out', LIMITS.total)
  if (isActive(run) && error instanceof CannotFetch) return finish(run, 'failed', error.message)
  if (isActive(run) && error instanceof RunProblem) return finish(run, 'failed', error.message, { needs: error.needs })
  const known = error instanceof ProviderError || error instanceof ApiError || error instanceof RunnerRefusal
  if (!known) console.error(`Looking at run ${run.id} failed:`, error)
  if (!run.failingSince) return save(run, { failingSince: new Date() })
  if (!isActive(run) || run.failingSince.getTime() > Date.now() - GIVE_UP_AFTER) return
  const what = error instanceof ProviderError ? error.message : 'The runner could not be reached or did not answer as expected.'
  // It is removed as soon as the runner can be reached again, which also ends whatever still runs.
  const removeAt = new Date()
  // Not 'stopped', which says that nothing was posted.
  if (run.kind === 'review' && (await isPosting(run))) return finish(run, 'failed', `${what} It is not known whether the review was posted, so look at the pull request.`, { removeAt })
  await finish(run, run.stopRequestedAt ? 'stopped' : 'failed', run.endReason ?? what, { removeAt })
}

// ---------------------------------------------------------------------------
// One run

/** Null if the runner does not know the run. */
const statusOf = (run: Run) =>
  runner.status(run.id).catch((error: unknown) => {
    if (error instanceof RunnerRefusal && error.code === 'not_found') return null
    throw error
  })

const openedBy = (run: Run) =>
  db.select().from(agentRunRepositories).where(eq(agentRunRepositories.runId, run.id)).orderBy(asc(agentRunRepositories.createdAt))

async function advance(run: Claimed, proven?: readonly string[]) {
  if (!run.stopRequestedAt) {
    // One that is excluded later is not only closed: its code is there already, so the run ends.
    const opened = await openedBy(run)
    const problem = await problemWith(db, { workspaceId: run.workspaceId, userId: run.starterId, issueKey: run.issueKey }, opened.map(({ repositoryId }) => repositoryId))
    const now = new Date()
    if (problem) await save(run, { stopRequestedAt: now, pushUntil: now, endReason: problem })
  }
  // Its review may be there already, although no answer came. That is settled first and from the host alone,
  // because once the runner has stopped the run, it no longer says that the work was done.
  if (run.stopRequestedAt && run.kind === 'review' && (await postReview(run))) return finish(run, 'done', null)
  // Again each time, because it is not known whether an earlier one arrived. It does nothing twice.
  if (run.stopRequestedAt) await runner.stop(run.id)

  // Before the events, so that once it says that the work has ended, no more of them can come.
  const status = await statusOf(run)
  // Also of a run that is stopped, because what a push has moved stays moved.
  if (status) await finishStarted(run)
  if (status && status.work.state !== 'not_started') {
    if (run.state !== 'working') await save(run, { state: 'working', stage: 'work' })
    const isRead = await readEvents(run)
    if (status.work.state === 'ended' && isRead) return end(run, status.work.end)
    // The agent waits for this, and what it leaves unpublished at its end comes the same way.
    if (status.work.state === 'running' && !run.stopRequestedAt && run.kind === 'work') await handleRequest(run, status.fetch, proven)
    return
  }
  if (run.stopRequestedAt) return finish(run, 'stopped', run.endReason)
  if (run.state === 'working') throw new RunProblem('The runner no longer knows about this run. Its host may have been replaced.')
  // The agent opens what it needs once it works. See `opening.ts`.
  if (run.offered.length > 0) return work(run, proven)
  if (!status || status.fetch.state === 'not_started') return fetch(run)
  // Not once it says `work`: a start of that may still be on its way. See `reserveAccount`.
  if (run.stage === null) await save(run, { stage: 'fetch' })
  if (status.fetch.state === 'running') return
  if (status.fetch.end.outcome !== 'done') return end(run, status.fetch.end)
  await work(run, proven)
}

/** What the runner refuses while something is only in the way for now is tried again. */
async function startStage(run: Claimed, start: () => Promise<unknown>, reasons: Partial<Record<string, string>>) {
  await mustHoldClaim(run)
  try {
    await start()
  } catch (error) {
    if (!(error instanceof RunnerRefusal)) throw error
    // Also when it had started already and that answer was lost. Then the next look sees it.
    if (error.code === 'conflict') return
    if (error.code === 'stopped') {
      // Someone asked for that while the start was on its way. The next look ends the run accordingly.
      const [now] = await db.select({ stopRequestedAt: agentRuns.stopRequestedAt }).from(agentRuns).where(eq(agentRuns.id, run.id))
      if (now?.stopRequestedAt) return
      // Otherwise this is an instance that was replaced, and then this is not saved, or there is nothing to wait for.
      throw new RunProblem('The runner had already stopped this run.')
    }
    if (error.code === 'timed_out') throw new OutOfTime()
    const reason = reasons[error.code]
    // Only the work uses the sign-in, and gives reasons for these.
    const isAboutSignIn = reason !== undefined && (error.code === 'not_found' || error.code === 'expires_soon')
    throw new RunProblem(reason ?? 'The runner did not accept this run.', isAboutSignIn ? 'sign_in' : null)
  }
}

/**
 * Fixes the commit the run starts from, and returns it: the one that was fixed first, if there is one.
 */
async function pinCommit(run: Claimed, openedId: string, visibility: string, commit: string) {
  return whileMine(run, async (tx) => {
    const [{ baseSha }] = await tx
      .update(agentRunRepositories)
      .set({ visibility, baseSha: sql`coalesce(${agentRunRepositories.baseSha}, ${commit})` })
      .where(eq(agentRunRepositories.id, openedId))
      .returning({ baseSha: agentRunRepositories.baseSha })
    return baseSha!
  })
}

/** Branches at the host, by name. Null: there is none of that name. */
type Tips = Map<string, string | null>

/**
 * Takes over the branches of an earlier run as they are now, with whatever people have added. Returns them
 * with the one to go on with first. Where they were the first time is where they count from: if one moves
 * after that, the run does not push over it.
 */
async function pinTakenOver(run: Claimed, openedId: string, visibility: string, tips: Tips) {
  return whileMine(run, async (tx) => {
    await tx.update(agentRunRepositories).set({ visibility }).where(eq(agentRunRepositories.id, openedId))
    const rows = await tx.select().from(agentRunBranches).where(and(eq(agentRunBranches.runRepositoryId, openedId), eq(agentRunBranches.takenOver, true)))
    const pinned: { name: string; commit: string }[] = []
    for (const { id, name, startSha, pullRequestNumber } of rows) {
      const commit = startSha ?? tips.get(name)
      if (!commit) {
        if (pullRequestNumber === run.followsPullNumber) throw new RunProblem(`The branch ${name} is no longer there.`)
        continue
      }
      if (!startSha) await tx.update(agentRunBranches).set({ startSha: commit, pushedSha: commit }).where(eq(agentRunBranches.id, id))
      if (pullRequestNumber === run.followsPullNumber) pinned.unshift({ name, commit })
      else pinned.push({ name, commit })
    }
    return pinned
  })
}

async function fetch(run: Claimed) {
  const [opened] = await openedBy(run)
  const [repository] = opened?.repositoryId ? await db.select().from(repositories).where(eq(repositories.id, opened.repositoryId)) : []
  if (!opened || !repository) throw new RunProblem('This workspace no longer shows the repository.')

  const isReview = run.kind === 'review'
  // The name that a review has for its commit is no branch at the host. Until the commit is fixed, this only makes
  // sure that the starter can read the repository.
  const from = isReview && !opened.baseSha ? null : { branch: opened.baseBranch, commit: opened.baseSha, follow: run.followsPullNumber === null ? null : opened.id }
  const seen = await readToFetch(run, repository, from)
  if (!isReview && !seen.canWrite) throw new CannotFetch(`The account it was started with can no longer change ${seen.name}.`)

  // Before access is given, and never taken back. If this is tried again, it starts from the same commit.
  if (seen.visibility !== 'public' && !run.openedPrivateAt) await save(run, { openedPrivateAt: new Date() })
  // Its files are named as they are at this moment, and the text says where they will be.
  const start = isReview && !opened.baseSha ? await beginReview(run, repository, opened.name) : seen.commit
  const base = { name: opened.baseBranch, commit: start }
  // The first is the one that is checked out.
  let branches: { name: string; commit: string }[]
  if (seen.tips) {
    const [followed, ...others] = await pinTakenOver(run, opened.id, seen.visibility, seen.tips)
    branches = [followed, base, ...others]
  } else branches = [{ ...base, commit: await pinCommit(run, opened.id, seen.visibility, start) }]
  const token = await tokenToFetch(repository)
  await startStage(
    run,
    // Under the name in the text that the starter saw, which says where the files are.
    () => runner.startFetch(run.id, { repository: opened.name, url: seen.url, branches, token }),
    { invalid: 'The runner cannot fetch this repository. Its address has to start with https://, and its branch needs an ordinary name.' },
  )
}

/** Throws unless it is still exactly the sign-in that the starter agreed to. */
function mustBeAgreedTo(run: Run, account: typeof agentAccounts.$inferSelect | undefined): asserts account {
  if (!account || account.status !== 'connected') throw new RunProblem(`${titleOf(run.agent)} is no longer connected.`, 'sign_in')
  // It waited, and someone signed in anew meanwhile, perhaps to another account than the starter agreed to.
  // While an attempt is stored, nobody has looked yet whether it has replaced the sign-in.
  if (account.revision !== run.accountRevision || account.signInId) {
    throw new RunProblem(`The sign-in to ${titleOf(run.agent)} has changed since this run was started, so it was not used. Start it again.`)
  }
}

/**
 * Saves that a start of the work may be on its way from now on, in one step with the check that the sign-in
 * is still the one agreed to. Whoever changes the sign-in marks the account first and then looks for such
 * runs (see `account-change.ts`), so either this sees the mark, or they see this and stop the run at the
 * runner. That also holds if the start is held up for however long, or this instance ends.
 *
 * Returns the volume, or null if the run has to wait or was stopped.
 */
const reserveAccount = (run: Claimed) =>
  whileMine(run, async (tx, now) => {
    if (now.stopRequestedAt || !run.accountId) return null
    const [account] = await tx.select().from(agentAccounts).where(eq(agentAccounts.id, run.accountId)).for('share')
    mustBeAgreedTo(run, account)
    if (account.busyUntil && account.busyUntil > new Date()) return null
    await tx.update(agentRuns).set({ stage: 'work' }).where(eq(agentRuns.id, run.id))
    return account.volumeId
  })

async function work(run: Claimed, proven?: readonly string[]) {
  const [account] = run.accountId ? await db.select().from(agentAccounts).where(eq(agentAccounts.id, run.accountId)) : []
  mustBeAgreedTo(run, account)
  // An agent that reviews gets no way to change or publish anything or to say something elsewhere, and cannot run what it reads.
  const allowed =
    run.kind === 'review'
      ? { readOnly: true as const }
      : { issue: run.issueId !== null, publish: (await preparePublishing(run, proven)) ?? undefined, ...(run.offered.length > 0 && { canOpen: true }) }
  const volumeId = await reserveAccount(run)
  if (!volumeId) return
  run.stage = 'work'
  await startStage(run, () => runner.startWork(run.id, { account: volumeId, prompt: run.input, ...(run.model && { model: run.model }), ...allowed }), {
    not_found: `${titleOf(run.agent)} is no longer connected.`,
    expires_soon: `The sign-in to ${titleOf(run.agent)} ends before the work could be done. Connect it again.`,
  })
}

/** Copies what is new to the log. False if there is still more. */
async function readEvents(run: Claimed) {
  const [{ last }] = await db.select({ last: max(agentRunEvents.sequence) }).from(agentRunEvents).where(eq(agentRunEvents.runId, run.id))
  let after = last ?? 0
  for (let reads = 0; reads < MAX_READS; reads++) {
    const events = await runner.events(run.id, after)
    if (events.length === 0) return true
    // The runner numbers them, always the same way, so one that is already there is the same one.
    await db
      .insert(agentRunEvents)
      .values(events.map((event) => ({ runId: run.id, sequence: event.cursor, kind: event.kind, text: textOf(event), createdAt: new Date(event.at) })))
      .onConflictDoNothing()
    after = events.at(-1)!.cursor
  }
  return false
}

const LIMITS = {
  total: 'It took longer than a run may take.',
  silence: 'Nothing was heard from it for too long.',
  turns: 'It took more turns than a run may take.',
}

async function end(run: Claimed, how: StageEnd) {
  if (how.outcome === 'done') {
    // Its answer is worth nothing until it is posted, so only then is it done.
    if (run.kind === 'review' && !(await postReview(run))) return finish(run, 'stopped', run.endReason)
    return finish(run, 'done', null)
  }
  if (how.outcome === 'stopped') return finish(run, 'stopped', run.endReason)
  if (how.outcome === 'timed_out') return finish(run, 'timed_out', LIMITS[how.limit])
  switch (how.reason) {
    case 'usage_limit':
      return finish(run, 'failed', how.resetsAt ? `${how.message} It resets at ${how.resetsAt}.` : how.message)
    case 'signed_out':
      // Only the sign-in it worked with. This can be heard long after, when there is a new one that works.
      if (run.accountId && run.accountRevision !== null) {
        await db
          .update(agentAccounts)
          .set({ status: 'expired', revision: sql`${agentAccounts.revision} + 1` })
          .where(and(eq(agentAccounts.id, run.accountId), eq(agentAccounts.revision, run.accountRevision), eq(agentAccounts.status, 'connected')))
      }
      return finish(run, 'failed', `${how.message} Connect it again.`, { needs: 'sign_in' })
    case 'lost':
      return finish(run, 'failed', 'Its containers are gone, perhaps because their host restarted. It can be started again.')
    case 'error':
      return finish(run, 'failed', how.message)
  }
}

async function finish(
  run: Claimed,
  state: 'done' | 'failed' | 'stopped' | 'timed_out',
  endReason: string | null,
  { removeAt, needs = null }: { removeAt?: Date; needs?: RunProblem['needs'] } = {},
) {
  // Those the runner could be asked about are over by now.
  await giveUpStarted(run)
  const isUnclear = await hasUnclearPush(run.id)
  const now = new Date()
  const isFailure = state === 'failed' || state === 'timed_out'
  // Its files stay for a while, but an instance that was replaced must not start anything in them. All
  // other runs are removed at once, which does the same. Saved together with the end, so that it is
  // still done if this instance ends right after, or if the runner cannot be told now.
  const stopPending = isFailure && !removeAt
  const changes = {
    stopPending,
    state,
    stage: null,
    endReason,
    needs,
    // It holds the code that was reviewed, which is not Sprout's to keep.
    ...(run.kind === 'review' && { input: '' }),
    endedAt: now,
    pushUntil: now,
    failingSince: null,
    removeAt: removeAt ?? (isFailure ? new Date(now.getTime() + KEEP_FILES) : now),
  }
  // Together, so that an end is told once, and only by the instance that saved it.
  await db.transaction(async (tx) => {
    await save(run, changes, tx)
    if (run.kind === 'review') await closeReview(tx, run.id)
    else if (state === 'done') await reviewDraftsOf(tx, run)
    // Whoever stopped it knows, unless there is something left to do. Without anyone having done so, there is a reason.
    if (state !== 'stopped' || endReason || isUnclear) await notifyOfRun(tx, run)
  })
  // Only after saving, which shows that this instance was not replaced. If it fails, `clearUp` does it.
  if (stopPending) await passOnStop(run).catch(() => {})
}

/**
 * Nothing about a review stays open once its run has ended, however that came. If it was given up while nobody
 * knew whether the host had taken the review, that is what the records say.
 */
async function closeReview(tx: Transaction, runId: string) {
  await tx.update(agentReviews).set({ places: null }).where(eq(agentReviews.runId, runId))
  await tx.update(agentReviews).set({ verdict: null, findings: null }).where(and(eq(agentReviews.runId, runId), eq(agentReviews.posting, 'started')))
  await tx
    .update(pullRequestActions)
    .set({ result: 'unknown' })
    .where(and(eq(pullRequestActions.requestId, runId), eq(pullRequestActions.action, 'agent_review'), eq(pullRequestActions.result, 'started')))
}

// ---------------------------------------------------------------------------
// Tidying up

/**
 * Has the runner remove runs that were deleted here, such as with their workspace. Also those it does not
 * know, because their first start may still be on its way. Each is tried again until the runner confirms it.
 */
async function removeDeleted() {
  const now = Date.now()
  const deleted = await db
    .update(agentRunsAtRunner)
    // In case this process ends. Another instance doing the same at once would do no harm.
    .set({ dueAt: new Date(now + CLAIM_FOR) })
    .where(
      and(
        lte(agentRunsAtRunner.dueAt, new Date(now)),
        notExists(db.select({ id: agentRuns.id }).from(agentRuns).where(eq(agentRuns.id, agentRunsAtRunner.runId))),
      ),
    )
    .returning({ id: agentRunsAtRunner.runId })
  await Promise.all(
    deleted.map(({ id }) =>
      remove(id).catch(async (error: unknown) => {
        if (!(error instanceof ApiError)) console.error(`Removing the deleted run ${id} failed:`, error)
        await db
          .update(agentRunsAtRunner)
          .set({ dueAt: new Date(Date.now() + RETRY_AFTER) })
          .where(eq(agentRunsAtRunner.runId, id))
      }),
    ),
  )
}

/** Has the runner remove whatever else is there that no run here needs. Deletes old logs. */
export async function tidy() {
  await db.delete(agentRunEvents).where(lt(agentRunEvents.createdAt, new Date(Date.now() - KEEP_LOG)))
  const there = await runner.list()
  if (there.length === 0) return
  const needed = await db
    .select({ id: agentRuns.id })
    .from(agentRuns)
    .where(and(inArray(agentRuns.id, there), or(inArray(agentRuns.state, ['preparing', 'working']), isNotNull(agentRuns.removeAt))))
  const ids = new Set(needed.map(({ id }) => id))
  const unneeded = there.filter((id) => !ids.has(id))
  // One that cannot be removed must not keep the others there.
  const results = await Promise.allSettled(unneeded.map(remove))
  for (const result of results) if (result.status === 'rejected') throw result.reason
}

/**
 * Lets runs start, looks at each one that is due and removes deleted ones. Resolves once all that is
 * over. `proven` is only for tests: see `provider-trial.ts`.
 */
export async function lookAtRuns(proven?: readonly string[]) {
  await admit()
  const looks: Promise<void>[] = []
  for (let run = await claim(); run; run = await claim()) looks.push(look(run, proven))
  await Promise.all([...looks, removeDeleted()])
}

export function startAgentWorker() {
  if (!runnerInstalled()) return
  let tidiedAt = 0
  const report = (what: string) => (error: unknown) => {
    // The runner's client has already said what is wrong with it.
    if (!(error instanceof ApiError)) console.error(`${what} failed:`, error)
  }
  setInterval(() => {
    // Not held up by a look that takes long: a run that is being looked at is not due.
    lookAtRuns().catch(report('Looking at the runs of agents'))
    if (tidiedAt > Date.now() - HOUR) return
    tidiedAt = Date.now()
    tidy().catch(report('Tidying up after agents'))
  }, LOOK_EVERY).unref()
}
