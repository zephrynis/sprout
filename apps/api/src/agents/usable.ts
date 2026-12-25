/**
 * The repositories a workspace shows, and which of them agents may use: as far as Sprout itself knows, and in
 * a run of one person, as far as the code host lets that person.
 */
import { and, asc, eq } from 'drizzle-orm'
import type { Auth } from '../auth.ts'
import { type ActingAccount, actAs, actingAccounts } from '../connections/actor.ts'
import { ProviderError } from '../connections/client.ts'
import type { AgentHost } from '../connections/code-host.ts'
import { findProvider } from '../connections/registry.ts'
import { asApiError } from '../connections/service.ts'
import { db } from '../db/client.ts'
import { agentExcludedRepositories, connections, integrations, repositories } from '../db/schema.ts'
import { ApiError } from '../http.ts'
import { isProven } from './provider-trial.ts'

export async function shownToAgents(workspaceId: string) {
  const rows = await db
    .select({ repository: repositories, integration: integrations, method: connections.method, exclusionId: agentExcludedRepositories.id })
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
    .where(eq(repositories.workspaceId, workspaceId))
    .orderBy(asc(repositories.name), asc(repositories.id))
  return rows.map(({ repository, integration, method, exclusionId }) => {
    const isSupported = findProvider(integration.provider).code?.agents !== undefined
    /** Why agents cannot work there although nobody keeps them out. */
    const problem = !isSupported
      ? `Agents cannot work with ${integration.name} yet.`
      : !integration.enabled
        ? 'An administrator has turned off the service it is on.'
        : method !== 'app'
          ? 'Agents need it to be connected through an installed GitHub App.'
          : null
    const canPublish = !repository.private && isProven(integration.baseUrl)
    return { repository, integration, exclusionId, problem, isUsable: problem === null && exclusionId === null, canPublish }
  })
}

/** How many repositories are asked about at once. */
const AT_ONCE = 8

/** In the order they came. */
export async function someAtOnce<T, R>(items: T[], work: (item: T) => Promise<R>): Promise<R[]> {
  const results: R[] = []
  for (let at = 0; at < items.length; at += AT_ONCE) results.push(...(await Promise.all(items.slice(at, at + AT_ONCE).map(work))))
  return results
}

type Shown = Awaited<ReturnType<typeof shownToAgents>>[number]

export interface UsableRepository extends Pick<Shown, 'repository' | 'integration'> {
  host: AgentHost
  /** As the code host names it now. */
  name: string
  visibility: 'public' | 'private' | 'internal' | 'unknown'
  canWrite: boolean
  /** The default one. */
  branch: string
}

/** Agents may use it here, but not in this run. */
export interface LeftOut {
  name: string
  /** The person uses another account there, cannot see it, or it has no branch. */
  why: 'other_account' | 'no_access' | 'empty'
}

export interface Candidates {
  shown: Shown[]
  /** Whose account the run would use. Undefined if the person has none that can act. */
  acting: ActingAccount | undefined
  leftOut: LeftOut[]
}

/**
 * Which repositories a run of this person could use, before the code host is asked. A run acts with one
 * account, and people can have chosen different ones for different repositories. So it is the one they use
 * in most of them, and those where they use another are left out.
 */
export async function candidatesFor(auth: Auth): Promise<Candidates> {
  const shown = (await shownToAgents(auth.workspace.id)).filter(({ isUsable }) => isUsable)
  if (shown.length === 0) throw new ApiError(409, 'agents_off', 'This workspace shows no repository that agents may use.')
  const accounts = await Promise.all(shown.map(async ({ repository, integration }) => (await actingAccounts(auth, integration, repository.id))[0]))
  const groups = new Map<string, number>()
  for (const account of accounts) {
    if (account && !account.isExpired && !account.isIdentityOnly) groups.set(account.connectionId, (groups.get(account.connectionId) ?? 0) + 1)
  }
  // The first of those that are used equally often, which does not depend on anything but the names.
  const most = [...groups].reduce<[string, number] | null>((best, one) => (best && best[1] >= one[1] ? best : one), null)
  if (!most) return { shown: shown.slice(0, 1), acting: accounts[0], leftOut: [] }
  const isIts = (i: number) => accounts[i]?.connectionId === most[0]
  return {
    shown: shown.filter((_, i) => isIts(i)),
    acting: accounts.find((account) => account?.connectionId === most[0]),
    leftOut: shown.filter((_, i) => !isIts(i)).map(({ repository }) => ({ name: repository.name, why: 'other_account' })),
  }
}

/** Asks the code host as the person themselves, so that nobody gets an agent to read what they cannot. */
export async function readUsable(auth: Auth, { shown, acting, leftOut }: Candidates) {
  const usable: UsableRepository[] = []
  const missing: LeftOut[] = []
  let refusal: ProviderError | null = null
  const read = await someAtOnce(shown, async ({ repository, integration }) => {
    const host = findProvider(integration.provider).code!.agents!
    try {
      return { host, seen: await actAs(auth, integration, repository.id, (actor) => host.repository(actor, repository), acting?.connectionId) }
    } catch (error) {
      // A clear no is about this one. Anything else says nothing, and then the list would be another one next time.
      if (error instanceof ProviderError && error.isAnswer) return { host, error }
      return asApiError(error)
    }
  })
  for (const [i, { host, seen, error }] of read.entries()) {
    const { repository, integration } = shown[i]
    if (error) {
      refusal ??= error
      missing.push({ name: repository.name, why: 'no_access' })
    } else if (!seen.defaultBranch) missing.push({ name: seen.name, why: 'empty' })
    else usable.push({ repository, integration, host, name: seen.name, visibility: seen.visibility, canWrite: seen.canWrite, branch: seen.defaultBranch })
  }
  const service = shown[0].integration.name
  if (usable.length === 0) {
    if (refusal) asApiError(refusal)
    throw new ApiError(409, 'empty', `${missing.map(({ name }) => name).join(', ')} has no branch to start from.`)
  }
  if (!usable.some(({ canWrite }) => canWrite)) {
    throw new ApiError(409, 'read_only', `Your ${service} account cannot change ${usable.length === 1 ? usable[0].name : 'any of the repositories that agents may use'}.`)
  }
  // Nothing but an account that is there and can act gets this far.
  return { acting: acting!, usable, leftOut: [...leftOut, ...missing] }
}
