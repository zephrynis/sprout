/**
 * Starting and stopping runs. What happens in between is in `worker.ts`. See docs/agents-design.md,
 * section 7.
 */
import { randomInt } from 'node:crypto'
import { and, eq, inArray, isNull, sql } from 'drizzle-orm'
import { z } from 'zod'
import { type Auth, requireSession } from '../auth.ts'
import { actAs, actingAccounts } from '../connections/actor.ts'
import { asApiError } from '../connections/service.ts'
import { findProvider } from '../connections/registry.ts'
import { type Database, db } from '../db/client.ts'
import {
  agentAccounts,
  agentExcludedRepositories,
  agentRunRepositories,
  agentRuns,
  agentSettings,
  connections,
  integrations,
  issueEvents,
  issues,
  repositories,
  users,
  workspaceMembers,
} from '../db/schema.ts'
import { ApiError, notFound } from '../http.ts'
import { notify } from '../notify.ts'
import { findRepository } from '../pulls/repositories.ts'
import type { Run } from './claim.ts'
import { promptFor } from './prompt.ts'
import { type Settling, hasUnclearPush, settleUnclear, showUnclear } from './run-publishing.ts'
import { runner, runnerInstalled } from './runner.ts'

export const ACTIVE = ['queued', 'preparing', 'working'] as const
export const isActive = ({ state }: Pick<Run, 'state'>) => ACTIVE.some((active) => active === state)

/** The runner's own limit unless its operator changed it. The runner checks the sign-in again with the one it has. */
const USUAL_RUN_MS = 60 * 60_000

const refuse = (code: string, message: string) => new ApiError(409, code, message)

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

/** Everything a run needs, checked as the person who is about to start it. */
async function prepare(auth: Auth, { issueKey, repositoryId, note }: Wanted) {
  requireSession(auth)
  if (!runnerInstalled()) throw new ApiError(404, 'agents_not_installed', 'Agents are not installed here.')
  const [issue] = await db.select().from(issues).where(and(eq(issues.workspaceId, auth.workspace.id), eq(issues.key, issueKey)))
  if (!issue) throw notFound('Issue')
  const { repository, integration } = await findRepository(auth, repositoryId)
  const host = findProvider(integration.provider).code?.agents
  if (!host) throw refuse('not_supported', `Agents cannot work with ${integration.name} yet.`)
  const problem = await problemWith(db, { workspaceId: auth.workspace.id, userId: auth.user.id }, repositoryId)
  if (problem) throw refuse('agents_off', problem)

  const [account] = await db
    .select()
    .from(agentAccounts)
    .where(and(eq(agentAccounts.userId, auth.user.id), eq(agentAccounts.provider, 'claude')))
  if (account?.status !== 'connected') throw refuse('not_signed_in', 'Connect Claude Code in your account settings first.')
  if (account.expiresAt && account.expiresAt.getTime() < Date.now() + USUAL_RUN_MS) {
    throw refuse('expires_soon', 'Your sign-in to Claude Code ends before the work could be done. Connect it again first.')
  }

  // As themselves, so that nobody gets an agent to read what they cannot.
  const seen = await actAs(auth, integration, repository.id, (actor) => host.repository(actor, repository)).catch(asApiError)
  if (!seen.canWrite) throw refuse('read_only', `Your ${integration.name} account cannot change ${seen.name}.`)
  if (!seen.defaultBranch) throw refuse('empty', `${seen.name} has no branch to start from.`)
  const [acting] = await actingAccounts(auth, integration, repository.id)
  const input = await promptFor(db, issue, { name: seen.name, branch: seen.defaultBranch }, note)
  return { issue, repository, account, acting, seen: { ...seen, defaultBranch: seen.defaultBranch }, input }
}

/** What a run would be sent. */
export async function previewRun(auth: Auth, wanted: Wanted) {
  const { input, seen } = await prepare(auth, wanted)
  return { input, repository: seen.name, branch: seen.defaultBranch }
}

const letters = 'abcdefghijkmnpqrstuvwxyz23456789'
const shortId = () => Array.from({ length: 6 }, () => letters[randomInt(letters.length)]).join('')

const findByRequest = async (auth: Auth, requestId: string) => {
  const [run] = await db.select().from(agentRuns).where(and(eq(agentRuns.starterId, auth.user.id), eq(agentRuns.requestId, requestId)))
  return run ?? null
}

/**
 * Puts a run in the queue, and the issue in progress. `input` is the text the person saw: if it would
 * be another one by now, they have to look again. The same `requestId` is the same press of a button.
 */
export async function startRun(auth: Auth, { input, requestId, ...wanted }: Wanted & { input: string; requestId: string }): Promise<Run> {
  requireSession(auth)
  const earlier = await findByRequest(auth, requestId)
  if (earlier) return earlier
  const ready = await prepare(auth, wanted)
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
    const [run] = await tx
      .insert(agentRuns)
      .values({
        workspaceId: auth.workspace.id,
        issueId: issue.id,
        issueKey: issue.key,
        starterId: auth.user.id,
        connectionId: acting.connectionId,
        accountId: account.id,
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

async function find(auth: Auth, id: string) {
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

const mayManage = (auth: Auth, run: Run) => run.starterId === auth.user.id || auth.role === 'owner'

/**
 * What any member may see. Nothing of the log, which can quote code: reading that takes access to
 * every repository the run opened, and comes with its page.
 */
export async function showRun(auth: Auth, id: string) {
  const { run, starterName } = await find(auth, id)
  const isManager = mayManage(auth, run)
  return {
    id: run.id,
    issueKey: run.issueKey,
    state: run.state,
    isStopping: isActive(run) && run.stopRequestedAt !== null,
    starter: run.starterId && starterName ? { id: run.starterId, name: starterName } : null,
    endReason: isManager ? run.endReason : null,
    /** Someone has to look at its branches before it can publish again. See `showUnclearPush`. */
    hasUnclearPush: isManager && (await hasUnclearPush(id)),
    // They name branches, which the agent named.
    warnings: run.starterId === auth.user.id ? run.warnings : [],
    createdAt: run.createdAt,
    startedAt: run.startedAt,
    endedAt: run.endedAt,
  }
}

async function findManaged(auth: Auth, id: string) {
  const { run } = await find(auth, id)
  if (!mayManage(auth, run)) throw new ApiError(403, 'forbidden', 'Only whoever started it and workspace owners can do this.')
  return run
}

/** The push of which nobody knows how it ended, and where its branches are now. */
export const showUnclearPush = async (auth: Auth, id: string) => showUnclear(auth, await findManaged(auth, id))

export const settleUnclearPush = async (auth: Auth, id: string, settling: Settling) => settleUnclear(auth, await findManaged(auth, id), settling)

export async function stopRun(auth: Auth, id: string) {
  const { run } = await find(auth, id)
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
