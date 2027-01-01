/**
 * Acting as a person at a host. Everything that changes something there needs an `ActorClient`,
 * and only this file can make one: from a connection that is personal, belongs to the person who acts,
 * is for the same service, and says whose account it is. If there is none there is no other way,
 * neither the workspace's connection nor the app's own identity.
 *
 * `actAs` is for the person who is signed in in this browser, or whose connected app starts a run of an agent for
 * them (see `asRunStarter`). Work done in the background has none, and so cannot use it. The exceptions are `actForRun` and `actForReview`: whoever started a run of an agent has
 * agreed to a few things being done with their account while it goes on, and these can do nothing else.
 */
import { and, desc, eq } from 'drizzle-orm'
import { type Auth, requirePerson } from '../auth.ts'
import { db } from '../db/client.ts'
import { type integrations, agentReviews, agentRunRepositories, agentRuns, connections, pullRequestAccounts, repositories } from '../db/schema.ts'
import { ApiError } from '../http.ts'
import { ProviderClient, type ProviderResponse, type RequestOptions, isRead } from './client.ts'
import type { RepoRef } from './code-host.ts'
import { type Connection, type LoadedConnection, useConnection } from './credentials.ts'

type Integration = typeof integrations.$inferSelect

/** Not exported, so nothing outside this file can construct an actor. */
const madeHere = Symbol('actAs')

export class ActorClient extends ProviderClient {
  /** Whose account it is at the host. */
  readonly account: { id: string; name: string }
  readonly connection: Pick<Connection, 'id' | 'method' | 'scopes'>
  /** Also makes this type different from a plain client that happens to have the same fields. */
  readonly #made: typeof madeHere

  constructor(made: typeof madeHere, { connection, integration, provider }: LoadedConnection, token: string, renew: (() => Promise<string>) | null) {
    if (made !== madeHere) throw new Error('Only actAs, actForRun and actForReview make an actor.')
    super(provider, integration, token, renew)
    this.#made = made
    this.account = { id: connection.accountId!, name: connection.accountName ?? connection.name }
    this.connection = { id: connection.id, method: connection.method, scopes: connection.scopes }
  }

  get isActor() {
    return this.#made === madeHere
  }

  /** Whether anything has been sent that could have changed something. */
  hasWritten = false

  override request(address: string, options: RequestOptions = {}): Promise<ProviderResponse> {
    if (isRead(options)) return super.request(address, options)
    this.hasWritten = true
    // Merging a large repository takes a while, and giving up early leaves people not knowing.
    return super.request(address, { timeoutMs: 30_000, ...options })
  }
}

/**
 * Acts for whoever started a run. Sends only what `PublishingHost.kindOf` knows, and changes something only
 * while the run goes on. What the caller says about its own request, as `isRead` does, counts for nothing.
 */
class RunActor extends ActorClient {
  readonly #runId: string
  readonly #repo: RepoRef

  constructor(made: typeof madeHere, loaded: LoadedConnection, token: string, renew: (() => Promise<string>) | null, runId: string, repo: RepoRef) {
    super(made, loaded, token, renew)
    this.#runId = runId
    this.#repo = repo
  }

  override async request(address: string, options: RequestOptions = {}): Promise<ProviderResponse> {
    const kind = this.provider.code?.publishing?.kindOf(this, this.#repo, address, options) ?? null
    if (kind === null) throw new Error('A run of an agent may not do this.')
    if (kind === 'write') await openRun(this.#runId)
    // Said anew, because it also decides whether a lost answer can mean that something was changed.
    return super.request(address, { ...options, isRead: kind === 'read' })
  }
}

/**
 * Posts the review of a run that reviews. Sends only what `ReviewingHost.kindOf` knows: a look at the one pull
 * request it is about, and a review of it that neither approves nor blocks.
 */
class ReviewActor extends ActorClient {
  readonly #runId: string
  readonly #repo: RepoRef
  readonly #number: number

  constructor(made: typeof madeHere, loaded: LoadedConnection, token: string, renew: (() => Promise<string>) | null, runId: string, repo: RepoRef, number: number) {
    super(made, loaded, token, renew)
    this.#runId = runId
    this.#repo = repo
    this.#number = number
  }

  override async request(address: string, options: RequestOptions = {}): Promise<ProviderResponse> {
    const kind = this.provider.code?.reviewing?.kindOf(this, this.#repo, this.#number, address, options) ?? null
    if (kind === null) throw new Error('A review by an agent may not do this.')
    if (kind === 'write') await openReview(this.#runId)
    return super.request(address, { ...options, isRead: kind === 'read' })
  }
}

/** The same for a run that reviews. It never has the permission to push, so `openRun` turns it down. */
async function openReview(id: string) {
  const [found] = await db
    .select({ run: agentRuns, number: agentReviews.number })
    .from(agentRuns)
    .innerJoin(agentReviews, eq(agentReviews.runId, agentRuns.id))
    .where(eq(agentRuns.id, id))
  const isOpen = found && found.run.kind === 'review' && found.run.state === 'working' && !found.run.stopRequestedAt
  if (!isOpen) throw new ApiError(403, 'run_ended', 'This review has ended, so nothing more can be posted.')
  return found
}

/** A run whose permission to act has not ended. It ends before anything else when someone stops the run. */
async function openRun(id: string) {
  const [run] = await db.select().from(agentRuns).where(eq(agentRuns.id, id))
  const isOpen = run && run.kind === 'work' && ['preparing', 'working'].includes(run.state) && !run.stopRequestedAt && (!run.pushUntil || run.pushUntil > new Date())
  if (!isOpen) throw new ApiError(403, 'run_ended', 'This run has ended, so nothing more can be published.')
  return run
}

/**
 * Runs something as the person who started a run, in one repository that the run has opened, without their
 * browser. Pressing Start gave the permission. It is for this one account, and ends with the run.
 *
 * The limits hold for what is sent through `actor`, whoever builds the request. They do not hold for
 * `loaded`: that is the starter's whole connection, from which their own token can be read. It is there for
 * `withPushToken`, which makes a narrow token from it, and for finding the provider. So `use` is trusted
 * code of Sprout's, and must not pass `loaded` on to anything else, or anything the agent wrote into it.
 */
export async function actForRun<T>(
  runId: string,
  /** The name the run opened it under. */
  opened: string,
  use: (actor: ActorClient, loaded: LoadedConnection, repo: RepoRef) => Promise<T>,
): Promise<T> {
  const run = await openRun(runId)
  return asStarter(run, opened, use, (loaded, token, renew, repository) => new RunActor(madeHere, loaded, token, renew, runId, repository))
}

/**
 * Runs something as the person whose agent reviews a pull request. Asking for the review gave the permission, or
 * starting the work whose drafts the workspace has reviewed. It is for posting that one review, and `actor` can do
 * nothing else. What the comment at `actForRun` says about `loaded` holds here too.
 */
export async function actForReview<T>(runId: string, use: (actor: ActorClient, loaded: LoadedConnection, repo: RepoRef) => Promise<T>): Promise<T> {
  const { run, number } = await openReview(runId)
  return asStarter(run, null, use, (loaded, token, renew, repository) => new ReviewActor(madeHere, loaded, token, renew, runId, repository, number))
}

async function asStarter<T>(
  run: typeof agentRuns.$inferSelect,
  /** The name the run opened the repository under. Null for a review, which has only one. */
  opened: string | null,
  use: (actor: ActorClient, loaded: LoadedConnection, repo: RepoRef) => Promise<T>,
  makeActor: (loaded: LoadedConnection, token: string, renew: (() => Promise<string>) | null, repository: RepoRef) => ActorClient,
): Promise<T> {
  const [repository] = await db
    .select({ hostId: repositories.hostId, name: repositories.name, integrationId: repositories.integrationId })
    .from(agentRunRepositories)
    .innerJoin(repositories, eq(repositories.id, agentRunRepositories.repositoryId))
    .where(and(eq(agentRunRepositories.runId, run.id), opened === null ? undefined : eq(agentRunRepositories.name, opened)))
  if (!repository) throw new ApiError(403, 'no_repository', 'This workspace no longer shows the repository.')
  const noAccount = () => new ApiError(403, 'no_account', 'The code host account this run was started with is no longer there, or no longer theirs.')
  if (!run.connectionId) throw noAccount()
  return useConnection(run.connectionId, (client, loaded) => use(client as ActorClient, loaded, repository), {
    answers: true,
    makeClient(loaded, token, renew) {
      const { connection } = loaded
      const isTheirs = connection.ownerType === 'personal' && run.starterId !== null && connection.userId === run.starterId
      if (!isTheirs || connection.integrationId !== repository.integrationId || !connection.accountId || connection.config.access === 'identify') throw noAccount()
      return makeActor(loaded, token, renew, repository)
    },
  })
}

export interface ActingAccount {
  connectionId: string
  name: string
  /** Its sign-in has ended, so it has to be connected again first. */
  isExpired: boolean
  /** Connected only to say who they are. */
  isIdentityOnly: boolean
  /** The one Sprout uses here unless told otherwise. */
  isChosen: boolean
}

/** Someone's own accounts at a service, the one used in this repository first. */
export async function actingAccounts(auth: Auth, integration: Pick<Integration, 'id'>, repositoryId: string): Promise<ActingAccount[]> {
  const rows = await db
    .select({ connection: connections, chosen: pullRequestAccounts.connectionId })
    .from(connections)
    .leftJoin(
      pullRequestAccounts,
      and(
        eq(pullRequestAccounts.connectionId, connections.id),
        eq(pullRequestAccounts.userId, auth.user.id),
        eq(pullRequestAccounts.repositoryId, repositoryId),
      ),
    )
    .where(and(eq(connections.ownerType, 'personal'), eq(connections.userId, auth.user.id), eq(connections.integrationId, integration.id)))
    .orderBy(desc(connections.createdAt), connections.id)
  const accounts = rows
    // A token that cannot say whose it is can read, but nobody could be shown whose name an action would carry.
    .filter(({ connection }) => connection.accountId !== null)
    .map(({ connection, chosen }) => ({
      connectionId: connection.id,
      name: connection.accountName ?? connection.name,
      isExpired: connection.status === 'expired',
      isIdentityOnly: connection.config.access === 'identify',
      isChosen: chosen !== null,
    }))
  const canAct = (account: ActingAccount) => !account.isExpired && !account.isIdentityOnly
  const first = accounts.find(({ isChosen }) => isChosen) ?? accounts.find(canAct) ?? accounts[0]
  return accounts.map((account) => ({ ...account, isChosen: account === first })).sort((a, b) => Number(b.isChosen) - Number(a.isChosen))
}

/**
 * Runs something as the signed-in person, with the account they use in this repository.
 *
 * Whatever changes something passes `confirmedId`: the connection whose name the person saw when they
 * pressed the button. It is never a way to choose one. If Sprout would use another by now, nothing is
 * done, because the action would carry a name they did not agree to.
 */
export async function actAs<T>(
  auth: Auth,
  integration: Pick<Integration, 'id' | 'name'>,
  repositoryId: string,
  use: (actor: ActorClient) => Promise<T>,
  confirmedId?: string,
): Promise<T> {
  requirePerson(auth)
  const [account] = await actingAccounts(auth, integration, repositoryId)
  if (!account) throw new ApiError(403, 'no_account', `Connect your ${integration.name} account first.`)
  if (confirmedId !== undefined && account.connectionId !== confirmedId) {
    throw new ApiError(
      409,
      'account_changed',
      `The ${integration.name} account you act with here has changed to ${account.name} since you opened this. Nothing was sent. Check the account, then try again.`,
    )
  }
  if (account.isIdentityOnly) {
    throw new ApiError(403, 'identity_only', `Your ${integration.name} account is connected only to say who you are. Connect it again to act with it.`)
  }
  if (account.isExpired) throw new ApiError(403, 'expired', `Your sign-in to ${integration.name} has ended. Connect it again.`)
  return useConnection(account.connectionId, (client) => use(client as ActorClient), {
    answers: true,
    makeClient(loaded, token, renew) {
      const { connection } = loaded
      // Read again just now, so this holds whatever has changed since the list above was made.
      const isTheirs = connection.ownerType === 'personal' && connection.userId === auth.user.id && connection.integrationId === integration.id
      if (!isTheirs || !connection.accountId || connection.config.access === 'identify') {
        throw new ApiError(403, 'no_account', `Connect your ${integration.name} account first.`)
      }
      return new ActorClient(madeHere, loaded, token, renew)
    },
  })
}
