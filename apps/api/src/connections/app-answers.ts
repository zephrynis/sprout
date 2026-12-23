/**
 * What an installed app may do in a repository, kept in memory for a few minutes. These answers are
 * about the app and the same for everyone. What a person may do is asked each time, as themselves,
 * and the host checks every change again whatever is kept here.
 */
import { createHash } from 'node:crypto'
import type { ProviderClient } from './client.ts'
import type { Integration } from './credentials.ts'
import { type AppCredentials, type Provider } from './registry.ts'

const KEEP_MS = 3 * 60_000
const MAX_ENTRIES = 500

export interface AppAnswer {
  /** What the app was given in this repository. */
  granted: Record<string, string>
  /** What the app itself does not ask for yet. */
  appLacks: string[]
}

const answers = new Map<string, { integrationId: string; answer: AppAnswer; until: number }>()

export async function appAnswer(
  app: NonNullable<Provider['app']>,
  client: ProviderClient,
  credentials: AppCredentials,
  integration: Integration,
  repository: { hostId: string; name: string },
): Promise<AppAnswer> {
  const now = Date.now()
  for (const [key, { until }] of answers) if (until <= now) answers.delete(key)
  // Another app, address or key is another question.
  const parts = [integration.id, integration.baseUrl, integration.config.appId, integration.secrets, repository.hostId, repository.name]
  const key = createHash('sha256').update(JSON.stringify(parts)).digest('hex')
  const kept = answers.get(key)
  if (kept) return kept.answer
  const [granted, wanted] = await Promise.all([app.repositoryPermissions(client, credentials, repository.name), app.missing(client, credentials)])
  const answer = { granted: granted ?? {}, appLacks: wanted.permissions }
  // While something is missing, someone is probably putting that right: they should see it at once.
  if (answer.appLacks.length === 0 && app.unapproved(answer.granted).length === 0) {
    answers.set(key, { integrationId: integration.id, answer, until: now + KEEP_MS })
    if (answers.size > MAX_ENTRIES) answers.delete(answers.keys().next().value!)
  }
  return answer
}

/** The host says that something about the app changed. */
export function forgetAppAnswers(integrationId: string) {
  for (const [key, kept] of answers) if (kept.integrationId === integrationId) answers.delete(key)
}
