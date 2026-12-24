/**
 * The token an agent's commits are pushed with: made from the starter's own sign-in for one push and
 * for one repository. See docs/agents-design.md, section 6.
 *
 * Sprout asks GitHub to cancel it afterwards, once. That can fail, and never happens if Sprout is ended
 * in between. The token then works until GitHub ends it.
 *
 * It is not what keeps the agent to its own branches, because GitHub cannot limit a token to those.
 */
import { z } from 'zod'
import { ProviderClient, ProviderError } from '../connections/client.ts'
import type { RepoRef } from '../connections/code-host.ts'
import { type LoadedConnection, currentToken, loadConnection, openIntegration } from '../connections/credentials.ts'
import { isProven, notProven } from './provider-trial.ts'

const scopedToken = z.object({
  token: z.string().min(1),
  installation: z.object({ repository_selection: z.string(), permissions: z.record(z.string(), z.string()) }).nullish(),
})

const no = (message: string, status: number | null = null) => new ProviderError('unavailable', message, status)

/** Why GitHub made no token, as its documentation has it, so that whoever reads it knows what to change. */
function whyNoToken(status: number, wanted: Record<string, string>) {
  const start = `GitHub did not make a token for this repository alone (${status}).`
  if (status === 401) return `${start} It does not accept the GitHub App's client secret. An administrator has to look at the app.`
  if (status === 404) return `${start} It does not know the sign-in of the person who started this run. Connecting the GitHub account again may help.`
  if (status === 403 || status === 422) {
    const needs = Object.keys(wanted).filter((name) => name !== 'metadata').map((name) => (name === 'workflows' ? '"Workflows"' : '"Contents: read and write"'))
    return `${start} The GitHub App has to be installed there with ${needs.join(' and ')}, and with this repository among the chosen ones. The owner of the account has to approve new permissions.`
  }
  return start
}

/**
 * `use` gets the token only if GitHub confirms that it can do what is needed and nothing else.
 * Otherwise this throws. There is no way to push with the person's own token instead.
 *
 * Whoever calls this has to know that the connection belongs to the person who started the run.
 */
export async function withPushToken<T>(
  loaded: LoadedConnection,
  repo: RepoRef,
  { workflows }: { workflows: boolean },
  use: (token: string) => Promise<T>,
  /** Only for tests. See `provider-trial.ts`. */
  proven?: readonly string[],
): Promise<T> {
  const { connection, integration, provider } = loaded
  if (!isProven(integration.baseUrl, proven)) throw no(notProven)
  const { clientSecret } = openIntegration(integration)
  const { clientId } = integration.config
  const canNarrow = provider.id === 'github' && connection.ownerType === 'personal' && connection.method === 'oauth'
  if (!canNarrow || connection.config.access === 'identify' || !clientId || !clientSecret) {
    throw no(`Agents can only push for someone who has signed in to ${provider.name} through its app, to act with that account.`)
  }
  if (!integration.enabled) throw no(`${integration.name} is turned off.`)

  const app = { clientId, clientSecret }
  const client = new ProviderClient(provider, integration)
  // Anew, because the actor may have renewed the sign-in since `loaded` was read, and that ends the old token.
  const latest = await loadConnection(connection.id)
  if (!latest || latest.connection.ownerType !== 'personal' || latest.connection.userId !== connection.userId || latest.connection.accountId !== connection.accountId) {
    throw no('The code host account this run was started with is no longer there, or no longer theirs.')
  }
  const personToken = await currentToken(latest)
  // GitHub asks for "metadata" to list the token's repositories, which is done below. Every app has it.
  const wanted: Record<string, string> = { metadata: 'read', contents: 'write', ...(workflows ? { workflows: 'write' } : {}) }
  const response = await client.request(`${client.apiUrl}/applications/${encodeURIComponent(clientId)}/token/scoped`, {
    method: 'POST',
    authorization: `Basic ${Buffer.from(`${clientId}:${clientSecret}`).toString('base64')}`,
    json: { access_token: personToken, target: repo.name.split('/')[0], repository_ids: [Number(repo.hostId)], permissions: wanted },
  })
  if (response.status !== 200) throw no(whyNoToken(response.status, wanted), response.status)
  const answer = scopedToken.safeParse(response.data).data
  if (!answer) throw client.unexpected()
  const { token, installation } = answer
  // Cancelling this one would sign the person out.
  if (token === personToken) throw no('GitHub did not limit the token.')

  try {
    const permissions = installation?.permissions ?? {}
    const isExact =
      installation?.repository_selection === 'selected' &&
      Object.entries(permissions).every(([name, level]) => wanted[name] === level) &&
      // Whether it repeats "metadata", which every token has, does not matter.
      Object.entries(wanted).every(([name, level]) => name === 'metadata' || permissions[name] === level)
    if (!isExact) {
      const got = Object.entries(permissions).map(([name, level]) => `${name}: ${level}`).filter((text) => /^[a-z_]+: [a-z]+$/.test(text))
      const about = installation ? `for ${installation.repository_selection === 'selected' ? 'chosen' : 'all'} repositories, with ${got.join(', ') || 'no permissions'}` : 'without saying what it can do'
      throw no(`GitHub made a token with other permissions than Sprout asked for, so it was not used: ${about}.`)
    }

    const { repositories, truncated } = await provider.code!
      .listRepositories(new ProviderClient(provider, integration, token), 'oauth')
      .catch((error: unknown) => {
        // As an answer about this token. The person's own sign-in is not what was refused.
        if (error instanceof ProviderError) throw no(`Sprout could not check which repositories the token for this push reaches, so it was not used. ${error.message}`, error.status)
        throw error
      })
    if (truncated || repositories.length !== 1 || repositories[0].id !== repo.hostId) {
      throw no(`GitHub made a token that is not limited to this repository, so it was not used: it lists ${truncated ? 'more than ' : ''}${repositories.length}.`)
    }
    if (repositories[0].private) throw no('GitHub says that this repository is private. Agents publish only to public repositories.')
    return await use(token)
  } finally {
    try {
      await provider.oauth!.revoke!(client, app, token)
    } catch (error) {
      console.error('A token for a push may not have been cancelled. If so, it works until GitHub ends it:', (error as Error).message)
    }
  }
}