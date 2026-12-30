/**
 * Starting and stopping runs. What happens in between is in `worker.ts`. See docs/agents-design.md,
 * section 7.
 */
import { randomInt } from 'node:crypto'
import { and, asc, desc, eq, inArray, isNull, sql } from 'drizzle-orm'
import { z } from 'zod'
import { type Person, personOf, seesRun } from '../access.ts'
import { type Auth, checkStillAllowed, requirePerson } from '../auth.ts'
import { type ActingAccount, actAs, actingAccounts } from '../connections/actor.ts'
import type { Transaction } from '../connections/lock.ts'
import { asApiError } from '../connections/service.ts'
import { findProvider } from '../connections/registry.ts'
import { type Database, db, followUpDb } from '../db/client.ts'
import { findRepository } from '../pulls/repositories.ts'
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
  issues,
  pullRequests,
  repositories,
  users,
  workspaceMembers,
} from '../db/schema.ts'
import { ApiError, notFound } from '../http.ts'
import { changeStatus, isIssue, requireStatus } from '../issue-changes.ts'
import type { Run } from './claim.ts'
import { claudeRevision } from './identity.ts'
import { BEFORE_NOTE, promptFor } from './prompt.ts'
import { protectionOf, unknownIfRefused } from './protection.ts'
import { unclearMessage } from './publishing.ts'
import { isProven } from './provider-trial.ts'
import { publishProblem } from './publish-preview.ts'
import { type Settling, hasUnclearPush, settleUnclear, showUnclear } from './run-publishing.ts'
import { runner, runnerInstalled } from './runner.ts'
import { type UsableRepository, candidatesFor, readUsable, shownToAgents, someAtOnce } from './usable.ts'

export const ACTIVE = ['queued', 'preparing', 'working'] as const
export const isActive = ({ state }: Pick<Run, 'state'>) => ACTIVE.some((active) => active === state)

/** The runner's own limit unless its operator changed it. The runner checks the sign-in again with the one it has. */
export const USUAL_RUN_MS = 60 * 60_000

export const refuse = (code: string, message: string) => new ApiError(409, code, message)

// ---------------------------------------------------------------------------
// Whether a run may go on

/**
 * Why the starter may not have an agent work in all of these repositories, as far as Sprout itself knows, or
 * null. Asked when a run starts and again and again while it goes on, about those it has opened and with its
 * `issueKey`, whose team the starter has to see.
 */
export async function problemWith(
  database: Database,
  who: { workspaceId: string; userId: string | null; issueKey?: string },
  /** Null: the workspace no longer shows it. */
  repositoryIds: (string | null)[],
): Promise<string | null> {
  const [member] = who.userId
    ? await database
        .select({ role: workspaceMembers.role, seesIssue: who.issueKey === undefined ? sql<boolean>`true` : sql<boolean>`${seesRun(who as Person, sql`${who.issueKey}::text`)}` })
        .from(workspaceMembers)
        .where(and(eq(workspaceMembers.workspaceId, who.workspaceId), eq(workspaceMembers.userId, who.userId)))
    : []
  if (!member) return 'The person who started it is no longer in this workspace.'
  if (member.role === 'guest') return 'Guests of a workspace cannot use agents.'
  if (!member.seesIssue) return 'The person who started it can no longer see the issue.'
  const [settings] = await database
    .select({ enabled: agentSettings.enabled })
    .from(agentSettings)
    .where(eq(agentSettings.workspaceId, who.workspaceId))
  if (!settings?.enabled) return 'Agents are turned off in this workspace.'
  if (repositoryIds.length === 0) return null

  const ids = repositoryIds.filter((id) => id !== null)
  const found = await database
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
    .where(and(inArray(repositories.id, ids), eq(repositories.workspaceId, who.workspaceId)))
  const isOne = repositoryIds.length === 1
  if (found.length < repositoryIds.length) return `This workspace no longer shows ${isOne ? 'the repository' : 'a repository it has opened'}.`
  for (const { repository, enabled, method, excludedId } of found) {
    if (!enabled) return `An administrator has turned off the service ${isOne ? 'the repository' : repository.name} is on.`
    if (excludedId) return `An owner has kept agents out of ${isOne ? 'this repository' : repository.name}.`
    if (method !== 'app') return `Agents need ${isOne ? 'this repository' : repository.name} to be connected through an installed GitHub App.`
  }
  return null
}

// ---------------------------------------------------------------------------
// Starting

interface Wanted {
  issueKey: string
  note: string
}

/** Which accounts a run uses, exactly: the sign-in to Claude Code and the connection to the code host. */
export interface RunAccounts {
  claude: string
  connectionId: string
}

export const accountsChanged = () =>
  refuse('accounts_changed', 'The accounts this would use have changed since you opened this. Look at them again, then start it.')

/**
 * The accounts that a run in one repository needs, of the person who is about to start it. `shown` are those
 * they agreed to. They never choose one: if Sprout would use others by now, nothing is started.
 */
export async function prepareAccounts(auth: Auth, { repository, integration }: Awaited<ReturnType<typeof findRepository>>, shown?: RunAccounts) {
  const provider = findProvider(integration.provider)
  const host = provider.code?.agents
  if (!host) throw refuse('not_supported', `Agents cannot work with ${integration.name} yet.`)
  const problem = await problemWith(db, { workspaceId: auth.workspace.id, userId: auth.user.id }, [repository.id])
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
  await checkStillAllowed(tx, auth)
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

/** Everything a run needs that changes one repository, checked as the person who is about to start it. */
export async function prepareIn(auth: Auth, repositoryId: string, shown?: RunAccounts) {
  const { repository, integration } = await findRepository(auth, repositoryId)
  const { host, account, acting } = await prepareAccounts(auth, { repository, integration }, shown)

  // As themselves, so that nobody gets an agent to read what they cannot.
  const seen = await actAs(auth, integration, repository.id, (actor) => host.repository(actor, repository), acting?.connectionId).catch(asApiError)
  if (!seen.canWrite) throw refuse('read_only', `Your ${integration.name} account cannot change ${seen.name}.`)
  return { repository, integration, host, account, acting, seen }
}

type Prepared = Awaited<ReturnType<typeof prepareIn>>

export function requireRunner(auth: Auth) {
  requirePerson(auth)
  if (!runnerInstalled()) throw new ApiError(404, 'agents_not_installed', 'Agents are not installed here.')
}

async function prepare(auth: Auth, { issueKey, note }: Wanted, shown?: RunAccounts) {
  requirePerson(auth)
  if (!runnerInstalled()) throw new ApiError(404, 'agents_not_installed', 'Agents are not installed here.')
  const [issue] = await db.select().from(issues).where(isIssue(personOf(auth), issueKey))
  if (!issue) throw notFound('Issue')
  const problem = await problemWith(db, { workspaceId: auth.workspace.id, userId: auth.user.id }, [])
  if (problem) throw refuse('agents_off', problem)
  const candidates = await candidatesFor(auth)

  const [account] = await db
    .select()
    .from(agentAccounts)
    .where(and(eq(agentAccounts.userId, auth.user.id), eq(agentAccounts.provider, 'claude')))
  // First, so that whoever signed out or in again since is shown that, and not only what is missing now.
  if (shown && shown.claude !== claudeRevision(auth.user.id, account)) throw accountsChanged()
  if (shown && shown.connectionId !== candidates.acting?.connectionId) throw accountsChanged()
  if (account?.status !== 'connected') throw refuse('not_signed_in', 'Connect Claude Code in your account settings first.')
  // Until someone has looked at how it went, it is not known whose sign-in is there.
  if (account.signInId) throw refuse('not_signed_in', 'A sign-in to Claude Code was begun. Finish it or clear it away in your account settings first.')
  if (account.expiresAt && account.expiresAt.getTime() < Date.now() + USUAL_RUN_MS) {
    throw refuse('expires_soon', 'Your sign-in to Claude Code ends before the work could be done. Connect it again first.')
  }

  const { acting, usable, leftOut } = await readUsable(auth, candidates)
  // Recompute at start: the prompt binds the disclosure to the exact input the starter confirms.
  const choices = await someAtOnce(usable, (one) => previewRepository(auth, one, usable.length === 1, !shown))
  const { input, authors } = await promptFor(db, issue, choices, note)
  return { issue, account, acting, usable, choices, leftOut, input, authors }
}

/** What a run would be sent, and everything else its starter agrees to. */
export async function previewRun(auth: Auth, wanted: Wanted) {
  const { input, authors, choices, leftOut, account, acting } = await prepare(auth, wanted)
  // While the person reads. Without this, the test could hold up the start.
  void runner.prepare().catch(() => {})
  const [settings] = await db
    .select({ allowPrivateToPublic: agentSettings.allowPrivateToPublic, reviewDrafts: agentSettings.reviewDrafts })
    .from(agentSettings)
    .where(eq(agentSettings.workspaceId, auth.workspace.id))
  return {
    input,
    /** Goes between `input` and a note, when there is one that is not in it yet. */
    beforeNote: BEFORE_NOTE,
    authors,
    /** All it can use. With more than one, it opens what it needs. */
    repositories: choices,
    /** Those that agents may use in this workspace and this run cannot. */
    leftOut,
    /** Whether opening a private one ends publishing to public ones. */
    keepsPrivateApart: !settings?.allowPrivateToPublic,
    ...accountsShown(auth, account, acting),
    /** Another agent then reviews its drafts with the same accounts. To be sent back with the start, which agrees to that. */
    reviewsDrafts: settings?.reviewDrafts ?? false,
    usualMinutes: USUAL_RUN_MS / 60_000,
  }
}

async function previewRepository(auth: Auth, { repository, integration, host, name, branch, visibility, canWrite }: UsableRepository, isOnly: boolean, checkProtection: boolean) {
  const about = { id: repository.id, name, branch, isPrivate: visibility !== 'public', canWrite }
  if (!canWrite) return { ...about, canPublish: false, publishProblem: `Your account can only read ${name}.`, protection: null }
  // Among many, most can be private. Those are not asked about any further, because nothing is pushed there.
  if (!isOnly && !(visibility === 'public' && isProven(integration.baseUrl))) {
    return { ...about, canPublish: false, publishProblem: `${name} is not a public repository on github.com.`, protection: null }
  }
  const [protection, problem] = await Promise.all([
    checkProtection ? actAs(auth, integration, repository.id, (actor) => host.protection(actor, repository, branch)).catch(unknownIfRefused) : null,
    publishProblem(auth, integration, repository),
  ])
  return { ...about, canPublish: visibility === 'public' && problem === null, publishProblem: problem, protection }
}

/** Whose accounts a run would use, for the person to agree to. */
export const accountsShown = (auth: Auth, account: Prepared['account'], acting: Prepared['acting']) => ({
  /** Whose name its pushes and pull requests carry. */
  account: acting.name,
  /** The kind of Claude account, as Claude Code names it. */
  claudeKind: account.kind,
  /** To be sent back with the start. */
  accounts: { claude: claudeRevision(auth.user.id, account), connectionId: acting.connectionId } satisfies RunAccounts,
})

const letters = 'abcdefghijkmnpqrstuvwxyz23456789'
const shortId = () => Array.from({ length: 6 }, () => letters[randomInt(letters.length)]).join('')

export const findByRequest = async (auth: Auth, requestId: string) => {
  const [run] = await db.select().from(agentRuns).where(and(eq(agentRuns.starterId, auth.user.id), eq(agentRuns.requestId, requestId)))
  return run ?? null
}

/**
 * Puts a run in the queue, and the issue in progress. `input` is the text the person saw and `accounts`
 * whose work it would be: if either would be another one by now, they have to look again. The same
 * `requestId` is the same press of a button. `reviewsDrafts` is what they were told about reviews of its drafts.
 */
export async function startRun(
  auth: Auth,
  { input, requestId, accounts, reviewsDrafts, ...wanted }: Wanted & { input: string; requestId: string; accounts: RunAccounts; reviewsDrafts: boolean },
): Promise<Run> {
  requirePerson(auth)
  const earlier = await findByRequest(auth, requestId)
  if (earlier) return earlier
  const ready = await prepare(auth, wanted, accounts)
  if (ready.input !== input) {
    throw refuse('input_changed', 'The issue or repository permissions have changed since you opened this. Look at what will be sent again, then start it.')
  }
  const { issue, account, acting, usable } = ready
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
        reviewsDrafts,
        offeredPrivate: ready.choices.some(({ isPrivate }) => isPrivate),
        offered: usable.length > 1 ? ready.choices.map(({ id, name, canWrite, canPublish }) => ({ id, name, canWrite, canPublish })) : [],
        branchPrefix: `${prefix}/${issue.key.toLowerCase()}-${shortId()}`,
        requestId,
      })
      .onConflictDoNothing({ target: [agentRuns.starterId, agentRuns.requestId] })
      .returning()
    // The other press was a moment faster, and this waited for it.
    if (!run) return (await tx.select().from(agentRuns).where(and(eq(agentRuns.starterId, auth.user.id), eq(agentRuns.requestId, requestId))))[0]
    // The reviews use the starter's accounts too, so they agree to exactly what the workspace wants now.
    const [now] = await tx.select({ reviewDrafts: agentSettings.reviewDrafts }).from(agentSettings).where(eq(agentSettings.workspaceId, auth.workspace.id)).for('share')
    if (reviewsDrafts !== (now?.reviewDrafts ?? false)) {
      throw refuse('reviews_changed', 'Whether another agent reviews the drafts has changed since you opened this. Look at it again, then start it.')
    }
    // The only one is needed in any case, so it is fetched before the work. Of several, the agent opens what it needs.
    if (usable.length === 1) {
      const [{ repository, name, visibility, branch }] = usable
      await tx.insert(agentRunRepositories).values({
        ...{ runId: run.id, repositoryId: repository.id, integrationId: repository.integrationId, hostId: repository.hostId },
        ...{ name, access: 'write', visibility, canPublish: ready.choices[0].canPublish, baseBranch: branch },
      })
    }

    const inProgress = await requireStatus(tx, auth.workspace.id, { category: 'in_progress' })
    const [current] = await tx.select().from(issues).where(eq(issues.id, issue.id)).for('update')
    if (current && current.status !== 'in_progress') {
      await changeStatus(tx, current, inProgress, { userId: auth.user.id })
    }
    return run
  })
}

/**
 * Puts a run in the queue, together with whatever `also` saves. If the same press of a button has arrived
 * before, that one's run is the answer and nothing is saved.
 */
export const saveRun = (
  auth: Auth,
  { repository, account, acting, seen }: Pick<Prepared, 'repository' | 'account' | 'acting' | 'seen'>,
  values: Pick<typeof agentRuns.$inferInsert, 'issueId' | 'issueKey' | 'input' | 'branchPrefix' | 'followsId' | 'followsPullNumber' | 'openedPrivateAt' | 'offeredPrivate'> & { requestId: string },
  from: { baseBranch: string; baseSha?: string | null },
  also: (tx: Transaction, runRepositoryId: string) => Promise<void>,
  makeDraft?: () => Promise<void>,
): Promise<Run> =>
  (values.followsId ? followUpDb : db).transaction(async (tx) => {
    // Asking the code host took a while. Keep the agent account signed in until the run is saved.
    const [stillSignedIn] = await tx
      .select({ id: agentAccounts.id })
      .from(agentAccounts)
      .where(and(eq(agentAccounts.id, account.id), eq(agentAccounts.revision, account.revision), eq(agentAccounts.status, 'connected')))
      .for('share')
    if (!stillSignedIn) throw accountsChanged()
    // A draft action can refresh credentials on another connection. Lock the row only after it finishes.
    const checkConnection = async (lock: boolean) => {
      await checkStillAllowed(tx, auth)
      const query = tx
        .select({ config: connections.config })
        .from(connections)
        .where(and(eq(connections.id, acting.connectionId), eq(connections.userId, auth.user.id)))
      const [stillConnected] = await (lock ? query.for('share') : query)
      if (!stillConnected || stillConnected.config.access === 'identify') throw accountsChanged()
    }
    await checkConnection(!makeDraft)
    const [run] = await tx
      .insert(agentRuns)
      .values({
        ...values,
        workspaceId: auth.workspace.id,
        starterId: auth.user.id,
        // Reserve the prefix now, but defer the FK: its KEY SHARE lock would block
        // the draft action's OAuth refresh (FOR UPDATE on a separate connection).
        connectionId: makeDraft ? null : acting.connectionId,
        accountId: account.id,
        accountRevision: account.revision,
      })
      .onConflictDoNothing({ target: [agentRuns.starterId, agentRuns.requestId] })
      .returning()
    // The other press was a moment faster, and this waited for it.
    if (!run) return (await tx.select().from(agentRuns).where(and(eq(agentRuns.starterId, auth.user.id), eq(agentRuns.requestId, values.requestId))))[0]
    const [opened] = await tx
      .insert(agentRunRepositories)
      .values({
        ...{ runId: run.id, repositoryId: repository.id, integrationId: repository.integrationId, hostId: repository.hostId, name: seen.name },
        ...{ access: 'write', visibility: seen.visibility, canPublish: seen.visibility === 'public', ...from },
      })
      .returning({ id: agentRunRepositories.id })
    await also(tx, opened.id)
    if (makeDraft) {
      await makeDraft()
      await checkConnection(true)
      const [bound] = await tx.update(agentRuns).set({ connectionId: acting.connectionId }).where(eq(agentRuns.id, run.id)).returning()
      return bound
    }
    return run
  })

// ---------------------------------------------------------------------------
// Looking and stopping

/** A run about an issue in a team that the person does not see does not seem to exist. */
export async function findRun(auth: Auth, id: string) {
  requirePerson(auth)
  const [found] = z.uuid().safeParse(id).success
    ? await db
        .select({ run: agentRuns, starterName: users.name })
        .from(agentRuns)
        .leftJoin(users, eq(users.id, agentRuns.starterId))
        .where(and(eq(agentRuns.id, id), eq(agentRuns.workspaceId, auth.workspace.id), seesRun(personOf(auth), agentRuns.issueKey)))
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
  const [[issue], offered, opened, pulls] = await Promise.all([
    db.select({ key: issues.key, title: issues.title }).from(issues).where(eq(issues.id, run.issueId ?? sql`null`)),
    run.offered.length === 0
      ? []
      : db
          .select({ id: repositories.id, isPrivate: repositories.private, canPublishAt: integrations.baseUrl })
          .from(repositories)
          .innerJoin(integrations, eq(integrations.id, repositories.integrationId))
          .where(inArray(repositories.id, run.offered.filter((one) => one.canWrite && one.canPublish).map(({ id }) => id))),
    db
      .select({ id: repositories.id, name: repositories.name, visibility: agentRunRepositories.visibility, canPublish: agentRunRepositories.canPublish, canPublishAt: integrations.baseUrl })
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
      // Of one that goes on with a pull request, only that: the others are an earlier run's.
      .where(and(eq(agentRunRepositories.runId, run.id), run.followsPullNumber === null ? undefined : eq(pullRequests.number, run.followsPullNumber)))
      .orderBy(asc(agentRunBranches.createdAt), asc(agentRunBranches.id)),
  ])
  return {
    issue: issue ?? null,
    canPublish:
      opened.some(({ canPublishAt, visibility, canPublish }) => canPublish && visibility === 'public' && isProven(canPublishAt)) ||
      offered.some(({ id, canPublishAt, isPrivate }) => !opened.some((one) => one.id === id) && !isPrivate && isProven(canPublishAt)),
    /** How many it may open by itself. 0 for a run that has the only one from the start. */
    canOpen: run.offered.length,
    /** The pull request it goes on with, and the run before it, if that is still there. Null for a run that began anew. */
    follows: run.followsPullNumber === null ? null : { number: run.followsPullNumber, runId: run.followsId },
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
 * What any member may see who sees the issue's team. Nothing of the log, which can quote code: reading that takes access to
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
  requirePerson(auth)
  const [issue] = await db.select({ id: issues.id }).from(issues).where(isIssue(personOf(auth), issueKey))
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
