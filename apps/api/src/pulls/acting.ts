/**
 * Everything people do to pull requests from Sprout passes through here, so that the rules are in
 * one place: only as themselves, with the account they were shown, only on the version they have
 * seen, once for each press of a button, and always written down.
 *
 * Nothing is ever sent a second time by itself. If a host does not answer, the outcome is unknown:
 * Sprout reads what is there now and says so. That a pull request is merged by then does not show who
 * merged it, so only the host's word about this very action makes it done.
 */
import { and, desc, eq } from 'drizzle-orm'
import { type Auth, requireSession } from '../auth.ts'
import { type ActorClient, actAs, actingAccounts } from '../connections/actor.ts'
import { appAnswer } from '../connections/app-answers.ts'
import { ProviderClient, ProviderError } from '../connections/client.ts'
import { type Abilities, type Action, type LineComment, type NewPull, type SeenStack, type Side, locate } from '../connections/code-host.ts'
import { appCredentials } from '../connections/credentials.ts'
import { findProvider } from '../connections/registry.ts'
import { type Database, db } from '../db/client.ts'
import { type integrations, pullRequestAccounts, pullRequestActions, pullRequests, users } from '../db/schema.ts'
import { ApiError, notFound } from '../http.ts'
import { isUniqueViolation } from '../routes/auth.ts'
import { WHOLE, enqueue } from './queue.ts'
import { type FoundPull, readFiles } from './reading.ts'
import type { RepositoryRow } from './repositories.ts'
import { type PullRow, syncPullRequest } from './sync.ts'

type Integration = typeof integrations.$inferSelect
type Result = 'started' | 'done' | 'partial' | 'pending' | 'refused' | 'failed' | 'unknown'

/** Whether an administrator lets people act at this service. */
export const actionsEnabled = ({ provider, actionsEnabled: chosen }: Pick<Integration, 'provider' | 'actionsEnabled'>) =>
  chosen ?? findProvider(provider).actionsByDefault

function requireActions(integration: Integration) {
  if (!integration.enabled) throw new ApiError(403, 'actions_off', `${integration.name} is turned off.`)
  if (!actionsEnabled(integration)) {
    throw new ApiError(403, 'actions_off', `An administrator has turned off changing pull requests at ${integration.name} from Sprout.`)
  }
}

// ---------------------------------------------------------------------------
// What someone may do

/** What the app someone signed in through may do in this repository. Null for a pasted token, which cannot be asked. */
async function appPermissions(actor: ActorClient, integration: Integration, repository: RepositoryRow) {
  const provider = findProvider(integration.provider)
  if (!provider.app || actor.connection.method !== 'oauth') return null
  return appAnswer(provider.app, new ProviderClient(provider, integration), appCredentials(integration), integration, repository)
}

export async function showAbilities(auth: Auth, { pull, repository, integration }: FoundPull) {
  requireSession(auth)
  const accounts = await actingAccounts(auth, integration, repository.id)
  const [account] = accounts
  const body = (problem: string | null, abilities: Abilities | null = null) => ({
    /** Why nothing can be done, or null. */
    problem,
    account: account ? { connectionId: account.connectionId, name: account.name } : null,
    accounts: accounts.map(({ connectionId, name, isExpired, isIdentityOnly }) => ({ connectionId, name, usable: !isExpired && !isIdentityOnly })),
    abilities,
  })
  if (!integration.enabled || !actionsEnabled(integration)) return body('off')
  if (!account) return body('no_account')
  if (account.isIdentityOnly) return body('identity_only')
  if (account.isExpired) return body('expired')
  try {
    const code = findProvider(integration.provider).code!
    const abilities = await actAs(auth, integration, repository.id, async (actor) => {
      const app = await appPermissions(actor, integration, repository)
      const found = await code.abilities(actor, repository, pull.number, app?.granted ?? null)
      // An account can only approve what the app asks for, so an administrator has to go first.
      if (app && found.missing?.permissions.some((permission) => app.appLacks.includes(permission))) found.missing.who = 'administrator'
      return found
    })
    return body(null, abilities)
  } catch (error) {
    if (!(error instanceof ProviderError)) throw error
    if (error.kind === 'rejected') return body('expired')
    // This account cannot see the repository, though the workspace can.
    if (error.status === 404 || error.status === 403) return body('no_access')
    throw new ApiError(502, 'provider_failed', error.message)
  }
}

/** Uses another of someone's own accounts in this repository from now on. */
export async function chooseAccount(auth: Auth, { repository, integration }: FoundPull, connectionId: string) {
  requireSession(auth)
  const accounts = await actingAccounts(auth, integration, repository.id)
  if (!accounts.some((account) => account.connectionId === connectionId)) throw notFound('Account')
  const row = { userId: auth.user.id, repositoryId: repository.id, connectionId }
  await db
    .insert(pullRequestAccounts)
    .values(row)
    .onConflictDoUpdate({ target: [pullRequestAccounts.userId, pullRequestAccounts.repositoryId], set: { connectionId } })
}

// ---------------------------------------------------------------------------
// Doing something

/** A line comment as the browser sends it. */
export interface DraftComment {
  path: string
  side: Side
  line: number
  startLine?: number
  body: string
}
export type RequestedAction = Exclude<Action, { kind: 'review' }> | (Omit<Extract<Action, { kind: 'review' }>, 'comments'> & { comments: DraftComment[] })

const nameOf = (action: RequestedAction) =>
  action.kind === 'review' && action.verdict !== 'comment' ? action.verdict : action.kind === 'resolve' && !action.resolved ? 'reopen_thread' : action.kind

/** These are about the code as it was read, so they need it to be the same still. */
const isAboutCode = (action: RequestedAction) =>
  ['merge', 'enable_auto_merge', 'update_branch'].includes(action.kind) ||
  (action.kind === 'review' && (action.verdict !== 'comment' || action.comments.length > 0))

const headMoved = () =>
  new ApiError(409, 'head_moved', 'New commits have arrived since you opened this. Look at them first, then try again. Nothing was sent.')

const stackChanged = () =>
  new ApiError(409, 'stack_changed', 'What would be merged along with this pull request is not what you were shown. Look at the list again, then try again. Nothing was sent.')

/** Whether someone was told exactly what would be merged now: the same pull requests, at the same commits, into the same branch. */
const isSameStack = (seen: SeenStack | null, now: SeenStack | null) => {
  const key = (stack: SeenStack | null) => JSON.stringify(stack && [stack.base, stack.below.map(({ number, headSha }) => [number, headSha])])
  return key(seen) === key(now)
}

const alreadySent = () => new ApiError(409, 'already_sent', 'This has already been sent.')

/** Starts the record of an action. A second request with the same id is the same press of a button. */
async function begin(auth: Auth, entry: Omit<typeof pullRequestActions.$inferInsert, 'workspaceId' | 'userId' | 'result'>) {
  try {
    const [row] = await db
      .insert(pullRequestActions)
      .values({ ...entry, workspaceId: auth.workspace.id, userId: auth.user.id, result: 'started' })
      .returning({ id: pullRequestActions.id })
    return row.id
  } catch (error) {
    if (!isUniqueViolation(error)) throw error
    throw alreadySent()
  }
}

const finish = (id: string, result: Result, hostRef: string | null = null) =>
  db.update(pullRequestActions).set({ result, hostRef }).where(eq(pullRequestActions.id, id))

/** What a refusal means, in Sprout's own words. The host's are not repeated, because they can contain anything. */
function explain(error: ProviderError, host: string, isHeadBound: boolean) {
  if (error.kind === 'rejected') return new ApiError(403, 'expired', `Your sign-in to ${host} has ended. Connect it again.`)
  if (error.retryAt) return new ApiError(429, 'limited', `${host} is limiting requests from your account. Try again in a few minutes.`)
  switch (error.status) {
    case 401:
    case 403:
      return new ApiError(403, 'refused', `${host} did not allow this. Your account, or its connection to Sprout, does not have the permission it needs.`)
    case 404:
      return new ApiError(404, 'refused', `${host} could not find it, or does not let your account change it.`)
    case 405:
      return new ApiError(409, 'refused', `${host} will not merge it as it is now. A review or a check may be missing, or it may have conflicts.`)
    case 409:
      return new ApiError(409, 'refused', `${host} did not do this, because the pull request has changed or something is in the way. Look at it again.`)
    case 422:
    case 400:
      return new ApiError(409, 'refused', isHeadBound ? `${host} did not accept this. The pull request may have changed since you opened it.` : `${host} did not accept this.`)
    default:
      return new ApiError(502, 'provider_failed', `${error.message} Nothing was changed.`)
  }
}

/** Whether something may have been carried out although no proper answer came back. */
const isUnknown = (error: ProviderError, hasWritten: boolean) =>
  error.outcomeUnknown || (hasWritten && error.kind === 'unavailable' && error.retryAt === null && (error.status === null || error.status >= 500))

/** Whether this press of a button has arrived before. Said first, so that nobody is told that nothing was sent when it was. */
async function refuseRepeated(auth: Auth, requestId: string) {
  const sent = await db.$count(pullRequestActions, and(eq(pullRequestActions.userId, auth.user.id), eq(pullRequestActions.requestId, requestId)))
  if (sent > 0) throw alreadySent()
}

/** Runs an action as the person, and writes down how it ended whatever happens. */
async function perform<T extends { result: 'done' | 'partial' | 'pending'; hostRef?: string }>(
  auth: Auth,
  { integration, repository }: Pick<FoundPull, 'integration' | 'repository'>,
  entry: { requestId: string; connectionId: string; action: string; pullRequestId?: string; number?: number; headSha?: string; isHeadBound?: boolean },
  work: (actor: ActorClient) => Promise<T>,
): Promise<{ id: string; outcome: T | null }> {
  requireActions(integration)
  await refuseRepeated(auth, entry.requestId)
  let id: string | null = null
  let actor: ActorClient | null = null
  try {
    const outcome = await actAs(auth, integration, repository.id, async (given) => {
      actor = given
      id = await begin(auth, {
        requestId: entry.requestId,
        action: entry.action,
        pullRequestId: entry.pullRequestId ?? null,
        number: entry.number ?? null,
        headSha: entry.headSha ?? null,
        repositoryName: repository.name,
        accountName: given.account.name,
      })
      return work(given)
    }, entry.connectionId)
    await finish(id!, outcome.result, outcome.hostRef)
    return { id: id!, outcome }
  } catch (error) {
    if (error instanceof ProviderError) {
      if (isUnknown(error, (actor as ActorClient | null)?.hasWritten ?? false)) {
        await finish(id!, 'unknown')
        return { id: id!, outcome: null }
      }
      if (id) await finish(id, error.isAnswer ? 'refused' : 'failed')
      throw explain(error, integration.name, entry.isHeadBound ?? false)
    }
    if (id) await finish(id, error instanceof ApiError ? 'refused' : 'failed')
    throw error
  }
}

/** Finds the lines being commented on in the changes themselves, which is also what the host will do. */
async function placeComments(found: FoundPull, comments: DraftComment[], headSha: string): Promise<LineComment[]> {
  if (comments.length === 0) return []
  const read = await readFiles(found)
  if (read.headSha !== headSha) throw headMoved()
  return comments.map((comment) => {
    const file = read.files.find(({ path }) => path === comment.path)
    const place = file && locate(file.patch, comment.side, comment.line)
    const start = comment.startLine === undefined || comment.startLine === comment.line ? null : comment.startLine
    if (!place || (start !== null && (start > comment.line || !locate(file.patch, comment.side, start)))) {
      throw new ApiError(400, 'invalid_request', 'One of the comments is on a line that is not part of the changes.')
    }
    return { path: file.path, previousPath: file.previousPath, side: comment.side, line: comment.line, startLine: start, ...place, body: comment.body }
  })
}

export async function act(auth: Auth, found: FoundPull, input: { requestId: string; connectionId: string; headSha: string; action: RequestedAction }) {
  const { pull, repository, integration } = found
  const { action, connectionId, headSha, requestId } = input
  const code = findProvider(integration.provider).code!
  const isHeadBound = isAboutCode(action)
  const isMerging = action.kind === 'merge' || action.kind === 'enable_auto_merge'
  const { id, outcome } = await perform(
    auth,
    found,
    { requestId, connectionId, action: nameOf(action), pullRequestId: pull.id, number: pull.number, headSha, isHeadBound },
    async (actor) => {
      // Read as the person, just now. This also makes sure that the repository is still the same one.
      const { headSha: now } = await code.version(actor, repository, pull.number)
      if (isHeadBound && now !== headSha) {
        await enqueue(db, repository.id, [pull.number])
        throw headMoved()
      }
      if (isMerging) {
        // The host is only told the top commit, so this is the last chance to notice a change further down.
        const stack = (await code.stack?.(actor, repository, pull.number)) ?? null
        if (!isSameStack(action.stack ?? null, stack)) throw stackChanged()
        const draft = action.kind === 'merge' ? stack?.below.find(({ isDraft }) => isDraft) : undefined
        if (draft) throw new ApiError(409, 'refused', `#${draft.number} would be merged too, and is still a draft. Nothing was sent.`)
      }
      const complete = action.kind === 'review' ? { ...action, comments: await placeComments(found, action.comments, headSha) } : action
      return code.act(actor, repository, pull.number, complete, now)
    },
  )
  // The others change too. The host needs a moment for that, and looking too early would show nothing new.
  if (isMerging && action.stack) await enqueue(db, repository.id, action.stack.below.map(({ number }) => number), 5000)
  // So that nobody is told later that it stopped, when someone here stopped it on purpose.
  if (action.kind === 'disable_auto_merge' && outcome) await db.update(pullRequests).set({ autoMerge: false }).where(eq(pullRequests.id, pull.id))
  const answered = await answer(found, id, outcome, action.kind === 'merge')
  if (answered.result !== 'pending' || answered.pull.state !== 'merged') return answered
  // Quick merges are over by now. Ask about this one at once, in case the page is closed before it does.
  const settled = await followUp(auth, { ...found, pull: answered.pull }, id).catch((error: unknown) => {
    if (!(error instanceof ApiError)) throw error
    return answered
  })
  return settled.result === 'pending' ? answered : settled
}

/** For a merge that the host has not confirmed. What is there now is said apart from how this one went. */
const mergedMeanwhile = (host: string) =>
  `It is merged now, but ${host} has not confirmed that this was your doing: someone else may have merged it.`

/**
 * Reads the pull request again, and says how the action went. The two are kept apart: `result` is only
 * ever what the host said about this action, and `pull` is what is there now. `isFresh` is false if
 * that could not be read, so that nobody takes an old state for the present one.
 */
async function answer(found: FoundPull, id: string, outcome: { result: Result; message?: string } | null, isMerge: boolean) {
  const { pull, repository, integration } = found
  const now = await syncPullRequest(repository, pull.number).catch((error: unknown) => {
    if (!(error instanceof ProviderError)) throw error
    return null
  })
  // The page will show it a little later if it could not be read just now.
  if (!now) await enqueue(db, repository.id, [pull.number])
  const host = integration.name
  const isMerged = isMerge && now?.state === 'merged'
  let message = outcome?.message ?? null
  if (!outcome || outcome.result === 'unknown') {
    message = `${host} did not answer in time, so it is not certain whether this was done. ${
      !now
        ? `Its present state could not be read either, so what you see may be out of date. Check at ${host} before trying again.`
        : isMerged
          ? mergedMeanwhile(host)
          : 'What you see now is up to date: check it before trying again.'
    }`
  } else if (outcome.result === 'pending' && isMerged) message = mergedMeanwhile(host)
  return { actionId: id, result: outcome?.result ?? ('unknown' as const), message, isFresh: now !== null, pull: (now ?? pull) as PullRow }
}

/** Asks what became of a merge that the host is still working on. */
export async function followUp(auth: Auth, found: FoundPull, actionId: string) {
  const [row] = await db
    .select()
    .from(pullRequestActions)
    .where(and(eq(pullRequestActions.id, actionId), eq(pullRequestActions.userId, auth.user.id), eq(pullRequestActions.pullRequestId, found.pull.id)))
  if (!row) throw notFound('Action')
  const { pull, repository, integration } = found
  const code = findProvider(integration.provider).code!
  const isMerge = row.action === 'merge'
  // One that is `unknown` can still be settled, if the host gave it a name to ask by.
  if (!['pending', 'unknown'].includes(row.result) || !row.hostRef || !code.outcome) return answer(found, row.id, { result: row.result as Result }, isMerge)
  const outcome = await actAs(auth, integration, repository.id, (actor) => code.outcome!(actor, repository, pull.number, row.hostRef!)).catch((error: unknown) => {
    if (error instanceof ProviderError) throw explain(error, integration.name, true)
    throw error
  })
  if (outcome === 'pending') {
    const message = isMerge && pull.state === 'merged' ? mergedMeanwhile(integration.name) : null
    return { actionId: row.id, result: 'pending' as const, message, isFresh: false, pull }
  }
  if (outcome === 'failed') {
    await finish(row.id, 'refused')
    const message = `${integration.name} did not merge it. A review or a check may be missing, it may have conflicts, or new commits have arrived.`
    return { ...(await answer(found, row.id, { result: 'refused', message }, false)) }
  }
  await finish(row.id, 'done')
  return answer(found, row.id, { result: 'done', ...(outcome === 'queued' ? { message: 'It is in the merge queue.' } : {}) }, false)
}

export async function openPull(auth: Auth, repository: RepositoryRow, integration: Integration, input: NewPull & { requestId: string; connectionId: string }) {
  const { requestId, connectionId, ...wanted } = input
  const code = findProvider(integration.provider).code!
  const { outcome } = await perform(auth, { repository, integration }, { requestId, connectionId, action: 'open' }, async (actor) => {
    await code.repository(actor, repository)
    return { result: 'done' as const, number: await code.open(actor, repository, wanted) }
  })
  if (!outcome) {
    await enqueue(db, repository.id, [WHOLE])
    throw new ApiError(502, 'unknown', `${integration.name} did not answer in time. The pull request may have been opened: look in the list in a moment before trying again.`)
  }
  const pull = await syncPullRequest(repository, outcome.number).catch((error: unknown) => {
    if (!(error instanceof ProviderError)) throw error
    return null
  })
  if (!pull) await enqueue(db, repository.id, [outcome.number])
  return { id: pull?.id ?? null, number: outcome.number }
}

/** Reads something only people who can act need, with their own account. */
export const readAsActor = <T>(auth: Auth, integration: Integration, repository: RepositoryRow, read: (actor: ActorClient) => Promise<T>) => {
  requireActions(integration)
  return actAs(auth, integration, repository.id, read).catch((error: unknown) => {
    if (error instanceof ProviderError) throw explain(error, integration.name, false)
    throw error
  })
}

/** What was done from Sprout: someone's own actions, or for owners everyone's in the workspace. */
export function listActions(database: Pick<Database, 'select'>, auth: Auth, everyone: boolean) {
  return database
    .select({
      id: pullRequestActions.id,
      action: pullRequestActions.action,
      result: pullRequestActions.result,
      repository: pullRequestActions.repositoryName,
      number: pullRequestActions.number,
      pullRequestId: pullRequestActions.pullRequestId,
      headSha: pullRequestActions.headSha,
      account: pullRequestActions.accountName,
      person: users.name,
      createdAt: pullRequestActions.createdAt,
    })
    .from(pullRequestActions)
    .leftJoin(users, eq(users.id, pullRequestActions.userId))
    .where(and(eq(pullRequestActions.workspaceId, auth.workspace.id), everyone ? undefined : eq(pullRequestActions.userId, auth.user.id)))
    .orderBy(desc(pullRequestActions.createdAt), desc(pullRequestActions.id))
    .limit(100)
}
