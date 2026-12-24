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
import { type LoadedConnection, currentToken, openIntegration } from '../connections/credentials.ts'
import { isProven, notProven } from './provider-trial.ts'

const scopedToken = z.object({
  token: z.string().min(1),
  installation: z.object({ repository_selection: z.string(), permissions: z.record(z.string(), z.string()) }).nullish(),
})

const no = (message: string, status: number | null = null) => new ProviderError('unavailable', message, status)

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
  const personToken = await currentToken(loaded)
  const wanted: Record<string, string> = { contents: 'write', ...(workflows ? { workflows: 'write' } : {}) }
  const response = await client.request(`${client.apiUrl}/applications/${encodeURIComponent(clientId)}/token/scoped`, {
    method: 'POST',
    authorization: `Basic ${Buffer.from(`${clientId}:${clientSecret}`).toString('base64')}`,
    json: { access_token: personToken, target: repo.name.split('/')[0], repository_ids: [Number(repo.hostId)], permissions: wanted },
  })
  if (response.status !== 200) throw no(`GitHub did not make a token for this repository alone (${response.status}).`, response.status)
  const answer = scopedToken.safeParse(response.data).data
  if (!answer) throw client.unexpected()
  const { token, installation } = answer
  // Cancelling this one would sign the person out.
  if (token === personToken) throw no('GitHub did not limit the token.')

  try {
    const permissions = installation?.permissions ?? {}
    // Every token of an app can see that a repository exists.
    const allowed: Record<string, string> = { ...wanted, metadata: 'read' }
    const isExact =
      installation?.repository_selection === 'selected' &&
      Object.entries(permissions).every(([name, level]) => allowed[name] === level) &&
      Object.keys(wanted).every((name) => permissions[name] === 'write')
    if (!isExact) throw no('GitHub made a token with other permissions than Sprout asked for.')

    const { repositories, truncated } = await provider.code!.listRepositories(new ProviderClient(provider, integration, token), 'oauth')
    if (truncated || repositories.length !== 1 || repositories[0].id !== repo.hostId) {
      throw no('GitHub made a token that is not limited to this repository.')
    }
    return await use(token)
  } finally {
    try {
      await provider.oauth!.revoke!(client, app, token)
    } catch (error) {
      console.error('A token for a push may not have been cancelled. If so, it works until GitHub ends it:', (error as Error).message)
    }
  }
}