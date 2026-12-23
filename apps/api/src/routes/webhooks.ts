/**
 * Events from outside services. An event is only a hint that something changed: Sprout looks up
 * the current state itself, so a late, repeated or out-of-order event does no harm.
 *
 * GitHub sends everything about its app to one address. GitLab and Forgejo are set up by hand for
 * each repository, which then has its own address and secret.
 */
import { and, eq, inArray, sql } from 'drizzle-orm'
import { type Context, Hono } from 'hono'
import { bodyLimit } from 'hono/body-limit'
import { z } from 'zod'
import { forgetAppAnswers } from '../connections/app-answers.ts'
import { ProviderError } from '../connections/client.ts'
import { checkConnection, integrationsEnabled, openIntegration, openRepository } from '../connections/credentials.ts'
import { type PullHint, type WebhookSupport, findProvider } from '../connections/registry.ts'
import { db } from '../db/client.ts'
import { connections, integrations, pullRequests, repositories } from '../db/schema.ts'
import { ApiError, errorBody } from '../http.ts'
import { enqueue } from '../pulls/queue.ts'

const MAX_BODY_BYTES = 5 * 1024 * 1024

/** The same answer whatever is wrong, so it does not reveal which integrations exist. */
const refused = () => new ApiError(401, 'invalid_signature', 'The signature is not valid.')

const limited = bodyLimit({
  maxSize: MAX_BODY_BYTES,
  onError: (c) => c.json(errorBody('too_large', 'The event is too large.'), 413),
})

/** Events often come in bursts, such as thirty checks starting at once. They are read about once. */
const SETTLE_MS = 5000

/** The stored secret, or nothing when it cannot be read: then no event can be trusted. */
function secretOf(open: () => { webhookSecret?: string }) {
  try {
    return open().webhookSecret
  } catch (error) {
    if (!(error instanceof ProviderError)) throw error
  }
}

/** Reads the body and checks its signature, which covers the exact bytes, before parsing anything. */
async function readSigned(c: Context, webhook: WebhookSupport, secret: string | undefined): Promise<unknown> {
  const body = Buffer.from(await c.req.arrayBuffer())
  if (!secret || !webhook.verify(c.req.raw.headers, body, secret)) throw refused()
  try {
    return JSON.parse(body.toString('utf8'))
  } catch {
    throw new ApiError(400, 'invalid_request', 'The event is not JSON.')
  }
}

/** Asks for the pull requests an event is about to be read again, in each workspace that shows them. */
async function noteEvent(shown: { id: string }[], hint: PullHint) {
  if (shown.length === 0) return
  const ids = shown.map(({ id }) => id)
  await db.update(repositories).set({ lastEventAt: new Date() }).where(inArray(repositories.id, ids))
  const byCommit = hint.sha
    ? await db
        .select({ repositoryId: pullRequests.repositoryId, number: pullRequests.number })
        .from(pullRequests)
        .where(and(inArray(pullRequests.repositoryId, ids), eq(pullRequests.headSha, hint.sha)))
    : []
  for (const id of ids) {
    const numbers = [...hint.numbers, ...byCommit.filter((row) => row.repositoryId === id).map(({ number }) => number)]
    await enqueue(db, id, numbers.filter((number) => number > 0 && number < 2 ** 31), SETTLE_MS)
  }
}

export const webhookRoutes = new Hono()
  /** Events of one repository, for hosts where each is set up by hand. */
  .post('/repositories/:id', limited, async (c) => {
    const id = c.req.param('id')
    if (!integrationsEnabled() || !z.uuid().safeParse(id).success) throw refused()
    const [found] = await db
      .select({ repository: repositories, integration: integrations })
      .from(repositories)
      .innerJoin(integrations, eq(integrations.id, repositories.integrationId))
      .where(eq(repositories.id, id))
    const webhook = found && findProvider(found.integration.provider).webhook
    if (!webhook || webhook.secret === 'app' || !found.integration.enabled) throw refused()
    const payload = await readSigned(c, webhook, secretOf(() => openRepository(found.repository)))
    const hint = webhook.pulls(c.req.raw.headers, payload)
    // Someone may have pasted the address into another repository.
    if (hint && hint.repositoryId === found.repository.hostId) await noteEvent([found.repository], hint)
    return c.body(null, 202)
  })

  .post('/:integrationId', limited, async (c) => {
    const id = c.req.param('integrationId')
    if (!integrationsEnabled() || !z.uuid().safeParse(id).success) throw refused()
    const [integration] = await db.select().from(integrations).where(eq(integrations.id, id))
    const webhook = integration && findProvider(integration.provider).webhook
    if (!webhook || webhook.secret !== 'app' || !integration.enabled) throw refused()
    const payload = await readSigned(c, webhook, secretOf(() => openIntegration(integration)))
    const hint = webhook.pulls(c.req.raw.headers, payload)
    if (hint) {
      const shown = await db
        .select({ id: repositories.id })
        .from(repositories)
        .where(and(eq(repositories.integrationId, integration.id), eq(repositories.hostId, hint.repositoryId)))
      await noteEvent(shown, hint)
    }
    const affected = webhook.affected?.(c.req.raw.headers, payload)
    if (affected) {
      if (affected.installationId !== undefined) forgetAppAnswers(integration.id)
      const rows = await db
        .select({ id: connections.id })
        .from(connections)
        .where(
          and(
            eq(connections.integrationId, integration.id),
            affected.installationId === undefined
              ? and(eq(connections.method, 'oauth'), eq(connections.accountId, affected.accountId ?? ''))
              : eq(sql`${connections.config} ->> 'installationId'`, affected.installationId),
          ),
        )
      // Answered first: the provider only waits a few seconds, and does not need the outcome.
      void Promise.all(rows.map((row) => checkConnection(row.id))).catch((error: unknown) =>
        console.error('Handling an event failed:', error),
      )
    }
    return c.body(null, 202)
  })
