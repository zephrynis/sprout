/**
 * Whether a run could publish, asked before it starts, so that nobody finds out only once the work is done.
 * It allows nothing: all of this is looked at again for every request, in `publishing.ts` and `push-token.ts`.
 */
import type { Auth } from '../auth.ts'
import { type ActorClient, actAs } from '../connections/actor.ts'
import { appAnswer } from '../connections/app-answers.ts'
import { ProviderClient, ProviderError } from '../connections/client.ts'
import { type Integration, appCredentials } from '../connections/credentials.ts'
import { lacking } from '../connections/providers/github-actions.ts'
import type { PublishingHost } from '../connections/providers/github-publishing.ts'
import { findProvider } from '../connections/registry.ts'
import { ApiError } from '../http.ts'
import type { RepositoryRow } from '../pulls/repositories.ts'
import { isProven, notProven } from './provider-trial.ts'
import { whyNotThere } from './publishing.ts'

/** What pushing and opening drafts take. */
const NEEDED = { contents: 'write', pull_requests: 'write' }

async function problemThere(actor: ActorClient, host: PublishingHost, integration: Integration, repository: RepositoryRow) {
  const provider = findProvider(integration.provider)
  const { app } = provider
  const canUseApp = app && actor.connection.method === 'oauth'
  // Asked at the same time, but what the repository says comes first.
  const asked = canUseApp ? (async () => appAnswer(app, new ProviderClient(provider, integration), appCredentials(integration), integration, repository))() : null
  asked?.catch(() => {})
  const why = whyNotThere(await host.repository(actor, repository))
  if (why) return why
  if (!asked) {
    return `Agents can only push for someone who has signed in to ${integration.name} through its app. This account is connected with an access token.`
  }
  const { granted } = await asked
  if (lacking(NEEDED, granted).length === 0) return null
  return 'The GitHub App needs "Contents: read and write" and "Pull requests: read and write" for this repository. Its owner sets them, and the owner of the account approves them.'
}

/** Why a run of this person could not publish there, or null. */
export async function publishProblem(auth: Auth, integration: Integration, repository: RepositoryRow, proven?: readonly string[]): Promise<string | null> {
  const host = findProvider(integration.provider).code?.publishing
  if (!host || !isProven(integration.baseUrl, proven)) return notProven
  try {
    return await actAs(auth, integration, repository.id, (actor) => problemThere(actor, host, integration, repository))
  } catch (error) {
    if (error instanceof ProviderError || error instanceof ApiError) return `Sprout could not find out whether it can. ${error.message}`
    throw error
  }
}
