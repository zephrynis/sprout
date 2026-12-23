/**
 * Acting as a person at a host. Everything that changes something there needs an `ActorClient`,
 * and only `actAs` can make one: from a connection that is personal, belongs to the person who is
 * signed in in this browser, is for the same service, and says whose account it is. If there is
 * none there is no other way, neither the workspace's connection nor the app's own identity.
 *
 * Work done in the background has no signed-in person, and so cannot get one.
 */
import { and, desc, eq } from 'drizzle-orm'
import { type Auth, requireSession } from '../auth.ts'
import { db } from '../db/client.ts'
import { type integrations, connections, pullRequestAccounts } from '../db/schema.ts'
import { ApiError } from '../http.ts'
import { ProviderClient, type ProviderResponse, type RequestOptions, isRead } from './client.ts'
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
    if (made !== madeHere) throw new Error('Only actAs makes an actor.')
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
  requireSession(auth)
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
