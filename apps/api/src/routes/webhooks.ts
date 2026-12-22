/**
 * Events from outside services. An event is only a hint that something changed: Sprout looks up
 * the current state itself, so a late, repeated or out-of-order event does no harm.
 *
 * For now these are GitHub saying that its app was uninstalled or suspended, or that someone
 * withdrew their sign-in.
 */
import { and, eq, sql } from 'drizzle-orm'
import { Hono } from 'hono'
import { bodyLimit } from 'hono/body-limit'
import { z } from 'zod'
import { ProviderError } from '../connections/client.ts'
import { checkConnection, integrationsEnabled, openIntegration } from '../connections/credentials.ts'
import { findProvider } from '../connections/registry.ts'
import { db } from '../db/client.ts'
import { connections, integrations } from '../db/schema.ts'
import { ApiError, errorBody } from '../http.ts'

const MAX_BODY_BYTES = 5 * 1024 * 1024

/** The same answer whatever is wrong, so it does not reveal which integrations exist. */
const refused = () => new ApiError(401, 'invalid_signature', 'The signature is not valid.')

export const webhookRoutes = new Hono().post(
  '/:integrationId',
  bodyLimit({ maxSize: MAX_BODY_BYTES, onError: (c) => c.json(errorBody('too_large', 'The event is too large.'), 413) }),
  async (c) => {
    const id = c.req.param('integrationId')
    if (!integrationsEnabled() || !z.uuid().safeParse(id).success) throw refused()
    const [integration] = await db.select().from(integrations).where(eq(integrations.id, id))
    const webhook = integration && findProvider(integration.provider).webhook
    if (!webhook || !integration.enabled) throw refused()

    // The signature covers the exact bytes, so it is checked before anything is parsed.
    const body = Buffer.from(await c.req.arrayBuffer())
    let secret: string | undefined
    try {
      secret = openIntegration(integration).webhookSecret
    } catch (error) {
      if (!(error instanceof ProviderError)) throw error
    }
    if (!secret || !webhook.verify(c.req.raw.headers, body, secret)) throw refused()

    let payload: unknown
    try {
      payload = JSON.parse(body.toString('utf8'))
    } catch {
      throw new ApiError(400, 'invalid_request', 'The event is not JSON.')
    }
    const affected = webhook.affected(c.req.raw.headers, payload)
    if (affected) {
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
  },
)
