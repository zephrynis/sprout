/**
 * Starting and stopping runs. What happens in between is in `worker.ts`. See docs/agents-design.md,
 * section 7.
 */
import { randomInt } from 'node:crypto'
import { and, asc, desc, eq, inArray, isNull, sql } from 'drizzle-orm'
import { z } from 'zod'
import { type Auth, requireSession } from '../auth.ts'
import { type ActingAccount, actAs, actingAccounts } from '../connections/actor.ts'
import type { Transaction } from '../connections/lock.ts'
import { asApiError } from '../connections/service.ts'
import { findProvider } from '../connections/registry.ts'
import { type Database, db } from '../db/client.ts'
import {
  agentAccounts,
  agentExcludedRepositories,
  agentReviews,
  agentRunBranches,
  agentRunRepositories,
  agentRuns,
  agentSettings,
  connections,
  integrations,
  issueEvents,
  issues,
  pullRequests,
  repositories,
  users,
  workspaceMembers,
} from '../db/schema.ts'
import { ApiError, notFound } from '../http.ts'
import { notify } from '../notify.ts'
import { findRepository } from '../pulls/repositories.ts'
import type { Run } from './claim.ts'
import { claudeRevision } from './identity.ts'
import { BEFORE_NOTE, promptFor } from './prompt.ts'
import { protectionOf, unknownIfRefused } from './protection.ts'
import { unclearMessage } from './publishing.ts'
import { isProven } from './provider-trial.ts'
import { publishProblem } from './publish-preview.ts'
import { type Settling, hasUnclearPush, settleUnclear, showUnclear } from './run-publishing.ts'
import { runner, runnerInstalled } from './runner.ts'
import { shownToAgents } from './usable.ts'

export const ACTIVE = ['queued', 'preparing', 'working'] as const
export const isActive = ({ state }: Pick<Run, 'state'>) => ACTIVE.some((active) => active === state)

/** The runner's own limit unless its operator changed it. The runner checks the sign-in again with the one it has. */
export const USUAL_RUN_MS = 60 * 60_000

export const refuse = (code: string, message: string) => new ApiError(409, code, message)

// ---------------------------------------------------------------------------
// Whether a run may go on

/**
 * Why the starter may not have an agent work in this repository, as far as Sprout itself knows, or
 * null. Asked when a run starts and again and again while it goes on.
 */
export async function problemWith(
  database: Database,
  who: { workspaceId: string; userId: string | null },
  repositoryId: string | null,
): Promise<string | null> {
  const [member] = who.userId
    ? await database
        .select({ userId: workspaceMembers.userId })
        .from(workspaceMembers)
        .where(and(eq(workspaceMembers.workspaceId, who.workspaceId), eq(workspaceMembers.userId, who.userId)))
    : []
  if (!member) return 'The person who started it is no longer in this workspace.'
  const [settings] = await database
    .select({ enabled: agentSettings.enabled })
    .from(agentSettings)
    .where(eq(agentSettings.workspaceId, who.workspaceId))
  if (!settings?.enabled) return 'Agents are turned off in this workspace.'

  const [found] = repositoryId
    ? await database
        .select({ repository: repositories, enabled: integrations.enabled, method: connections.method, excludedId: agentExcludedRepositories.id })
        .from(repositories)
        .innerJoin(integrations, eq(integrations.id, repositories.integrationId))
        .innerJoin(connections, eq(connections.id, repositories.connectionId))
        .leftJoin(
          agentExcludedRepositories,
          and(
            eq(agentExcludedRepositories.workspaceId, repositories.workspaceId),
            eq(agentExcludedRepositories.integrationId, repositories.integrationId),
            eq(agentExcludedRepositories.hostId, repositories.hostId),
          ),
        )
        .where(and(eq(repositories.id, repositoryId), eq(repositories.workspaceId, who.workspaceId)))
    : []
  if (!found) return 'This workspace no longer shows the repository.'
  if (!found.enabled) return 'An administrator has turned off the service the repository is on.'
  if (found.excludedId) return 'An owner has kept agents out of this repository.'
  if (found.method !== 'app') return 'Agents need this repository to be connected through an installed GitHub App.'
  return null
}

// ---------------------------------------------------------------------------
// Starting

interface Wanted {
  issueKey: string
  repositoryId: string
  note: string
}

/** Which accounts a run uses, exactly: the sign-in to Claude Code and the connection to the code host. */
export interface RunAccounts {
  claude: string
  connectionId: string
}

const accountsChanged = () =>
  refuse('accounts_changed', 'The accounts this would use have changed since you opened this. Look at them again, then start it.')

function requireAgents(auth: Auth) {
  requireSession(auth)
  if (!runnerInstalled()) throw new ApiError(404, 'agents_not_installed', 'Agents are not installed here.')
}

/**
 * The accounts that any kind of run needs, of the person who is about to start it. `shown` are those they
 * agreed to. They never choose one: if Sprout would use others by now, nothing is started.
 */
export async function prepareAccounts(auth: Auth, { repository, integration }: Awaited<ReturnType<typeof findRepository>>, shown?: RunAccounts) {
  requireAgents(auth)
  const provider = findProvider(integration.provider)
  const host = provider.code?.agents
  if (!host) throw refuse('not_supported', `Agents cannot work with ${integration.name} yet.`)
  const problem = await problemWith(db, { workspaceId: auth.workspace.id, userId: auth.user.id }, repository.id)
  if (problem) throw refuse('agents_off', problem)

  const [account] = await db
    .select()
    .from(agentAccounts)
    .where(and(eq(agentAccounts.userId, auth.user.id), eq(agentAccounts.provider, 'claude')))
  // First, so that whoever signed out or in again since is shown that, and not only what is missing now.
  if (shown && shown.claude !== claudeRevision(auth.user.id, account)) throw accountsChanged()
  const [acting] = await actingAccounts(auth, integration, repository.id)
  if (shown && shown.connectionId !== acting?.connectionId) throw accountsChanged()
  if (account?.status !== 'connected') throw refuse('not_signed_in', 'Connect Claude Code in your account settings first.')
  // Until someone has looked at how it went, it is not known whose sign-in is there.
  if (account.signInId) throw refuse('not_signed_in', 'A sign-in to Claude Code was begun. Finish it or clear it away in your account settings first.')
  if (account.expiresAt && account.expiresAt.getTime() < Date.now() + USUAL_RUN_MS) {
    throw refuse('expires_soon', 'Your sign-in to Claude Code ends before the work could be done. Connect it again first.')
  }
  // There may be none, which `actAs` then says.
  return { provider, host, account, acting }
}

/** Checks once more that both are as they were. Neither can change from here on until the run is saved with them. */
export async function holdAccounts(tx: Transaction, auth: Auth, account: typeof agentAccounts.$inferSelect, acting: ActingAccount) {
  const [stillSignedIn] = await tx
    .select({ id: agentAccounts.id })
    .from(agentAccounts)
    .where(and(eq(agentAccounts.id, account.id), eq(agentAccounts.revision, account.revision), eq(agentAccounts.status, 'connected')))
    .for('share')
  const [stillConnected] = await tx
    .select({ config: connections.config })
    .from(connections)
    .where(and(eq(connections.id, acting.connectionId), eq(connections.userId, auth.user.id)))
    .for('share')
  if (!stillSignedIn || !stillConnected || stillConnected.config.access === 'identify') throw accountsChanged()
}

/** Everything a run on an issue needs, checked as the person who is about to start it. */
async function prepare(auth: Auth, { issueKey, repositoryId, note }: Wanted, shown?: RunAccounts) {
  requireAgents(auth)
  const [issue] = await db.select().from(issues).where(and(eq(issues.workspaceId, auth.workspace.id), eq(issues.key, issueKey)))
  if (!issue) throw notFound('Issue')
  const { repository, integration } = await findRepository(auth, repositoryId)
  const { host, account, acting } = await prepareAccounts(auth, { repository, integration }, shown)

  // As themselves, so that nobody gets an agent to read what they cannot.
  const seen = await actAs(auth, integration, repository.id, (actor) => host.repository(actor, repository), acting?.connectionId).catch(asApiError)
  if (!seen.canWrite) throw refuse('read_only', `Your ${integration.name} account cannot change ${seen.name}.`)
  if (!seen.defaultBranch) throw refuse('empty', `${seen.name} has no branch to start from.`)
  const { input, authors } = await promptFor(db, issue, { name: seen.name, branch: seen.defaultBranch }, note)
  return { issue, repository, integration, host, account, acting, seen: { ...seen, defaultBranch: seen.defaultBranch }, input, authors }
}

/** What a run would be sent, and everything else its starter agrees to. */
export async function previewRun(auth: Auth, wanted: Wanted) {
  const { input, authors, seen, repository, integration, host, account, acting } = await prepare(auth, wanted)
  // While the person reads. Without this, the test could hold up the start.
  void runner.prepare().catch(() => {})
  const [settings] = await db.select({ reviewDrafts: agentSettings.reviewDrafts }).from(agentSettings).where(eq(agentSettings.workspaceId, auth.workspace.id))
  const [protection, problem] = await Promise.all([
    actAs(auth, integration, repository.id, (actor) => host.protection(actor, repository, seen.defaultBranch)).catch(unknownIfRefused),
    publishProblem(auth, integration, repository),
  ])
  return {
    input,
    /** Goes between `input` and a note, when there is one that is not in it yet. */
    beforeNote: BEFORE_NOTE,
    authors,
    repository: seen.name,
    branch: seen.defaultBranch,
    /** Whose name its pushes and pull requests carry. */
    account: acting.name,
    /** The kind of Claude account, as Claude Code names it. */
    claudeKind: account.kind,
    /** To be sent back with the start. */
    accounts: { claude: claudeRevision(auth.user.id, account), connectionId: acting.connectionId } satisfies RunAccounts,
    protection,
    canPublish: problem === null,
    /** Why not. */
    publishProblem: problem,
    /** Its drafts are then reviewed by another agent, with the same accounts. */
    reviewsDrafts: settings?.reviewDrafts ?? false,
    usualMinutes: USUAL_RUN_MS / 60_000,
  }
}

const letters = 'abcdefghijkmnpqrstuvwxyz23456789'
const shortId = () => Array.from({ length: 6 }, () => letters[randomInt(letters.length)]).join('')

export const findByRequest = async (auth: Auth, requestId: string) => {
  const [run] = await db.select().from(agentRuns).where(and(eq(agentRuns.starterId, auth.user.id), eq(agentRuns.requestId, requestId)))
  return run ?? null
}

/**
 * Puts a run in the queue, and the issue in progress. `input` is the text the person saw and `accounts`
 * whose work it would be: if either would be another one by now, they have to look again. The same
 * `requestId` is the same press of a button.
 */
export async function startRun(
  auth: Auth,
  { input, requestId, accounts, ...wanted }: Wanted & { input: string; requestId: string; accounts: RunAccounts },
): Promise<Run> {
  requireSession(auth)
  const earlier = await findByRequest(auth, requestId)
  if (earlier) return earlier
  const ready = await prepare(auth, wanted, accounts)
  if (ready.input !== input) {
    throw refuse('input_changed', 'The issue has changed since you opened this. Look at what will be sent again, then start it.')
  }
  const { issue, repository, account, acting, seen } = ready
  const [settings] = await db
    .select({ branchPrefix: agentSettings.branchPrefix })
    .from(agentSettings)
    .where(eq(agentSettings.workspaceId, auth.workspace.id))
  const prefix = settings.branchPrefix.replaceAll('{user}', acting.name)

  return db.transaction(async (tx) => {
    // Asking the code host took a while.
    await holdAccounts(tx, auth, account, acting)
    const [run] = await tx
      .insert(agentRuns)
      .values({
        workspaceId: auth.workspace.id,
        issueId: issue.id,
        issueKey: issue.key,
        starterId: auth.user.id,
        connectionId: acting.connectionId,
        accountId: account.id,
        accountRevision: account.revision,
        input,
        branchPrefix: `${prefix}/${issue.key.toLowerCase()}-${shortId()}`,
        requestId,
      })
      .onConflictDoNothing({ target: [agentRuns.starterId, agentRuns.requestId] })
      .returning()
    // The other press was a moment faster, and this waited for it.
    if (!run) return (await tx.select().from(agentRuns).where(and(eq(agentRuns.starterId, auth.user.id), eq(agentRuns.requestId, requestId))))[0]
    await tx.insert(agentRunRepositories).values({
      runId: run.id,
      repositoryId: repository.id,
      integrationId: repository.integrationId,
      hostId: repository.hostId,
      name: seen.name,
      access: 'write',
      visibility: seen.visibility,
      baseBranch: seen.defaultBranch,
    })

    const [current] = await tx.select().from(issues).where(eq(issues.id, issue.id)).for('update')
    if (current && current.status !== 'in_progress') {
      await tx.update(issues).set({ status: 'in_progress', updatedAt: new Date() }).where(eq(issues.id, issue.id))
      const [event] = await tx
        .insert(issueEvents)
        .values({ issueId: issue.id, type: 'status_changed', actorId: auth.user.id, target: 'In progress' })
        .returning({ id: issueEvents.id })
      await notify(tx, {
        workspaceId: auth.workspace.id,
        issueId: issue.id,
        eventId: event.id,
        type: 'status',
        actorId: auth.user.id,
        recipients: [current.assigneeId, current.createdById],
      })
    }
    return run
  })
}

// ---------------------------------------------------------------------------
// Looking and stopping

export async function findRun(auth: Auth, id: string) {
  requireSession(auth)
  const [found] = z.uuid().safeParse(id).success
    ? await db
        .select({ run: agentRuns, starterName: users.name })
        .from(agentRuns)
        .leftJoin(users, eq(users.id, agentRuns.starterId))
        .where(and(eq(agentRuns.id, id), eq(agentRuns.workspaceId, auth.workspace.id)))
    : []
  if (!found) throw notFound('Run')
  return found
}

export const mayManage = (auth: Auth, run: Run) => run.starterId === auth.user.id || auth.role === 'owner'

/**
 * The issue, and the repositories and pull requests that the workspace shows to every member anyway.
 * Names of branches are not among them, because the agent chose those.
 */
async function aboutRun(run: Run) {
  const [[issue], opened, pulls] = await Promise.all([
    db.select({ key: issues.key, title: issues.title }).from(issues).where(eq(issues.id, run.issueId ?? sql`null`)),
    db
      .select({ id: repositories.id, name: repositories.name, visibility: agentRunRepositories.visibility, canPublishAt: integrations.baseUrl })
      .from(agentRunRepositories)
      .innerJoin(repositories, eq(repositories.id, agentRunRepositories.repositoryId))
      .innerJoin(integrations, eq(integrations.id, repositories.integrationId))
      .where(eq(agentRunRepositories.runId, run.id))
      .orderBy(asc(agentRunRepositories.createdAt)),
    db
      .select({
        id: pullRequests.id,
        repositoryId: pullRequests.repositoryId,
        number: pullRequests.number,
        title: pullRequests.title,
        state: pullRequests.state,
        checksState: pullRequests.checksState,
        openedAt: pullRequests.openedAt,
      })
      .from(agentRunBranches)
      .innerJoin(agentRunRepositories, eq(agentRunRepositories.id, agentRunBranches.runRepositoryId))
      .innerJoin(
        pullRequests,
        and(eq(pullRequests.repositoryId, agentRunRepositories.repositoryId), eq(pullRequests.number, agentRunBranches.pullRequestNumber)),
      )
      .where(eq(agentRunRepositories.runId, run.id))
      .orderBy(asc(agentRunBranches.createdAt), asc(agentRunBranches.id)),
  ])
  return {
    issue: issue ?? null,
    canPublish: opened.some(({ canPublishAt, visibility }) => visibility === 'public' && isProven(canPublishAt)),
    repositories: opened.map(({ id, name, visibility }) => ({
      id,
      name,
      isPrivate: visibility !== 'public',
      pullRequests: pulls.filter(({ repositoryId }) => repositoryId === id).map(({ repositoryId: _, ...pull }) => pull),
    })),
  }
}

/** What a review is about and what came of it. The findings are in the pull request, which every member can read. */
async function aboutReview(run: Run) {
  const [found] = await db
    .select({
      review: agentReviews,
      pull: { id: pullRequests.id, title: pullRequests.title, state: pullRequests.state, headSha: pullRequests.headSha },
    })
    .from(agentReviews)
    .innerJoin(agentRunRepositories, eq(agentRunRepositories.runId, agentReviews.runId))
    .leftJoin(pullRequests, and(eq(pullRequests.repositoryId, agentRunRepositories.repositoryId), eq(pullRequests.number, agentReviews.number)))
    .where(eq(agentReviews.runId, run.id))
  if (!found) return null
  const { review, pull } = found
  const isPosted = review.posting === 'done'
  return {
    number: review.number,
    /** Null if this workspace no longer shows it. */
    pullRequest: pull && { id: pull.id, title: pull.title, state: pull.state },
    isAutomatic: review.isAutomatic,
    commit: review.headSha,
    verdict: isPosted ? (review.verdict as 'no_issues' | 'changes_needed') : null,
    findings: isPosted ? review.findings : null,
    /** Something was pushed since. */
    isOutdated: pull !== null && review.headSha !== null && pull.headSha !== review.headSha,
  }
}

/**
 * What any member may see. Nothing of the log, which can quote code: reading that takes access to
 * every repository the run opened, and comes with its page.
 */
export async function showRun(auth: Auth, id: string) {
  const { run, starterName } = await findRun(auth, id)
  const isManager = mayManage(auth, run)
  const isUnclear = isManager && (await hasUnclearPush(id))
  return {
    id: run.id,
    kind: run.kind as 'work' | 'review',
    /** The issue's key, or `#12` for a review. */
    issueKey: run.issueKey,
    review: run.kind === 'review' ? await aboutReview(run) : null,
    state: run.state,
    /** While it is prepared: null until the repository is being fetched, and `work` once that is done. */
    stage: run.state === 'preparing' ? run.stage : null,
    isStopping: isActive(run) && run.stopRequestedAt !== null,
    starter: run.starterId && starterName ? { id: run.starterId, name: starterName } : null,
    endReason: isManager ? run.endReason : null,
    /** For the starter alone: nobody else can do it. */
    needs: run.starterId === auth.user.id ? run.needs : null,
    canManage: isManager,
    /** Someone has to look at its branches before it can publish again. See `showUnclearPush`. */
    hasUnclearPush: isUnclear,
    // They name branches, which the agent named. The one about an unclear push would outlast settling it.
    warnings: run.starterId === auth.user.id ? run.warnings.filter((warning) => isUnclear || warning !== unclearMessage) : [],
    usualMinutes: USUAL_RUN_MS / 60_000,
    ...(await aboutRun(run)),
    createdAt: run.createdAt,
    startedAt: run.startedAt,
    endedAt: run.endedAt,
  }
}

/** For the issue's page: whether an agent can work on it, and the run that matters most now. */
export async function showForIssue(auth: Auth, issueKey: string) {
  requireSession(auth)
  const [issue] = await db.select({ id: issues.id }).from(issues).where(and(eq(issues.workspaceId, auth.workspace.id), eq(issues.key, issueKey)))
  if (!issue) throw notFound('Issue')
  const [settings] = await db.select({ enabled: agentSettings.enabled }).from(agentSettings).where(eq(agentSettings.workspaceId, auth.workspace.id))
  if (!runnerInstalled() || !settings?.enabled) return { isOn: false, repositories: [], run: null }
  const usable = (await shownToAgents(auth.workspace.id)).filter(({ isUsable }) => isUsable)
  const [latest] = await db
    .select({ id: agentRuns.id })
    .from(agentRuns)
    .where(and(eq(agentRuns.issueId, issue.id), eq(agentRuns.workspaceId, auth.workspace.id)))
    // One that works comes before one that waits for it, and both before those that have ended.
    .orderBy(sql`case when ${agentRuns.state} in ('preparing', 'working') then 0 when ${agentRuns.state} = 'queued' then 1 else 2 end`, desc(agentRuns.createdAt))
    .limit(1)
  return {
    isOn: true,
    repositories: usable.map(({ repository, canPublish }) => ({ id: repository.id, name: repository.name, canPublish })),
    run: latest ? await showRun(auth, latest.id) : null,
  }
}

/** Whether anything keeps the branches a run started from safe, for the people who can manage it. */
export async function showProtection(auth: Auth, id: string) {
  const { run } = await findRun(auth, id)
  // One that reviews can push to none.
  if (!mayManage(auth, run) || run.kind === 'review') return []
  const rows = await db
    .select({ repository: repositories, branch: agentRunRepositories.baseBranch })
    .from(agentRunRepositories)
    .innerJoin(repositories, eq(repositories.id, agentRunRepositories.repositoryId))
    .where(eq(agentRunRepositories.runId, id))
  return Promise.all(
    rows.map(async ({ repository, branch }) => ({ repositoryId: repository.id, branch, protection: await protectionOf(repository, branch) })),
  )
}

async function findManaged(auth: Auth, id: string) {
  const { run } = await findRun(auth, id)
  if (!mayManage(auth, run)) throw new ApiError(403, 'forbidden', 'Only whoever started it and workspace owners can do this.')
  return run
}

/** The push of which nobody knows how it ended, and where its branches are now. */
export const showUnclearPush = async (auth: Auth, id: string) => showUnclear(auth, await findManaged(auth, id))

export const settleUnclearPush = async (auth: Auth, id: string, settling: Settling) => settleUnclear(auth, await findManaged(auth, id), settling)

export async function stopRun(auth: Auth, id: string) {
  const { run } = await findRun(auth, id)
  if (!mayManage(auth, run)) throw new ApiError(403, 'forbidden', 'Only whoever started it and workspace owners can stop it.')
  const now = new Date()
  // Saved first, so that it holds whatever becomes of this request. The permission to push ends with it.
  const [waiting] = await db
    .update(agentRuns)
    .set({ state: 'stopped', stopRequestedAt: now, pushUntil: now, endedAt: now })
    .where(and(eq(agentRuns.id, id), eq(agentRuns.state, 'queued')))
    .returning({ id: agentRuns.id })
  if (waiting) return
  const [going] = await db
    .update(agentRuns)
    .set({ stopRequestedAt: now, pushUntil: now })
    .where(and(eq(agentRuns.id, id), inArray(agentRuns.state, ['preparing', 'working']), isNull(agentRuns.stopRequestedAt)))
    .returning({ id: agentRuns.id })
  if (!going) return
  // Sooner than the worker would, which does it again in case this fails. Nobody has to wait for it: the agent
  // gets some seconds to finish.
  void runner.stop(id).catch(() => {})
  await db
    .update(agentRuns)
    .set({ dueAt: sql`least(${agentRuns.dueAt}, now())` })
    .where(and(eq(agentRuns.id, id), isNull(agentRuns.claimId)))
}
