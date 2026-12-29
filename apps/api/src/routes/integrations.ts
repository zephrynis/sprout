/** The outside services this installation can connect to. Mounted at `/admin/integrations`, for administrators. */
import { randomUUID } from 'node:crypto'
import { and, count, eq, sql } from 'drizzle-orm'
import type { Context } from 'hono'
import { Hono } from 'hono'
import { z } from 'zod'
import { type AppEnv, requireAdmin } from '../auth.ts'
import { cancelAttempts } from '../connections/attempts.ts'
import { forgetAppAnswers } from '../connections/app-answers.ts'
import { ProviderClient, ProviderError } from '../connections/client.ts'
import {
  type Integration,
  appCredentials,
  integrationsEnabled,
  openIntegration,
  requireKey,
  sealIntegration,
} from '../connections/credentials.ts'
import { type Transaction, lockIntegration } from '../connections/lock.ts'
import { callbackAddress, returnOrigin } from '../connections/oauth.ts'
import { findProvider, listProviders } from '../connections/registry.ts'
import { asApiError } from '../connections/service.ts'
import { db } from '../db/client.ts'
import { aiConnections, type IntegrationConfig, agentRunRepositories, agentRuns, connections, integrations, oidcProviders, repositories } from '../db/schema.ts'
import { ApiError, jsonBody, notFound } from '../http.ts'
import { actionsEnabled } from '../pulls/acting.ts'
import { secretKeyId, secretKeys } from '../secrets.ts'
import { lockHeads } from '../sync/heads.ts'
import { isUniqueViolation } from './auth.ts'

const fields = {
  name: z.string().trim().min(1).max(60),
  baseUrl: z.string().trim().min(1).max(500),
  allowPrivateNetwork: z.boolean(),
  enabled: z.boolean(),
  /** Whether people may change pull requests there from Sprout. */
  actionsEnabled: z.boolean(),
  /** For providers whose OAuth application is registered by hand. Empty turns signing in off. */
  clientId: z.string().trim().max(500),
  clientSecret: z.string().max(2000),
}
const createBody = z.object({ ...fields, provider: z.string() }).partial().required({ provider: true, name: true })
const updateBody = z.object(fields).partial()

/** The address as it is stored: https unless private addresses are allowed, and nothing after the path. */
function normaliseAddress(value: string, allowPrivateNetwork: boolean) {
  const invalid = (message: string) => new ApiError(400, 'invalid_request', message)
  const url = URL.parse(value)
  if (!url || !['https:', 'http:'].includes(url.protocol)) {
    throw invalid('Enter the full address of the server, starting with https://.')
  }
  if (url.protocol === 'http:' && !allowPrivateNetwork) {
    throw invalid('The address must use https, unless private network addresses are allowed.')
  }
  if (url.username || url.password || url.search || url.hash) {
    throw invalid('Enter only the address of the server, without a user name, ? or #.')
  }
  return `${url.origin}${url.pathname}`.replace(/\/+$/, '')
}

/** An integration as administrators see it. Fields are named one by one so a secret is never sent back. */
function integrationBody(c: Context, integration: Integration, used: { personal: number; workspace: number }) {
  const origin = returnOrigin(c)
  const provider = findProvider(integration.provider)
  return {
    id: integration.id,
    provider: integration.provider,
    name: integration.name,
    baseUrl: integration.baseUrl,
    allowPrivateNetwork: integration.allowPrivateNetwork,
    enabled: integration.enabled,
    actionsEnabled: actionsEnabled(integration),
    /** False where acting has never been tried on a real server. */
    actionsProven: provider.actionsByDefault,
    clientId: integration.config.clientId ?? null,
    /** The GitHub App's page, once it has been created. */
    app: integration.config.appSlug ? { name: integration.config.appSlug, url: integration.config.appUrl ?? null } : null,
    /** The address to register with the provider. Null until Sprout knows its own. */
    callbackUrl: provider.oauth && origin ? callbackAddress(origin, integration.id) : null,
    /** How many connections use it. Not whose they are. */
    connections: used,
    createdAt: integration.createdAt,
  }
}

async function countConnections(id: string) {
  const rows = await db
    .select({ owner: connections.ownerType, total: count() })
    .from(connections)
    .where(eq(connections.integrationId, id))
    .groupBy(connections.ownerType)
  const of = (owner: string) => rows.find((row) => row.owner === owner)?.total ?? 0
  return { personal: of('personal'), workspace: of('workspace') }
}

const show = async (c: Context, integration: Integration) =>
  integrationBody(c, integration, await countConnections(integration.id))

export async function findIntegration(id: string) {
  const [integration] = z.uuid().safeParse(id).success
    ? await db.select().from(integrations).where(eq(integrations.id, id))
    : []
  if (!integration) throw notFound('Integration')
  return integration
}

/** Whether anything stored still needs the previous encryption key. */
async function previousKeyStatus() {
  const previous = secretKeys()?.previous
  if (!previous) return null
  const stored = await Promise.all([
    db.select({ value: integrations.secrets }).from(integrations),
    db.select({ value: connections.secrets }).from(connections),
    db.select({ value: repositories.secrets }).from(repositories),
    db.select({ value: aiConnections.secrets }).from(aiConnections),
    db.select({ value: oidcProviders.clientSecretEncrypted }).from(oidcProviders),
  ])
  return stored.flat().some(({ value }) => value && secretKeyId(value) === previous.id) ? 'in_use' : 'unused'
}

/** Changing the app people signed in through ends their sign-ins, so say so rather than letting them fail one by one. */
export async function expireSignIns(tx: Transaction, integrationId: string, method: 'oauth' | 'app', reason: string) {
  await tx
    .update(connections)
    .set({ status: 'expired', lastError: reason })
    .where(and(eq(connections.integrationId, integrationId), eq(connections.method, method)))
}

/** Locked throughout, so no credentials for the old address can be saved between the check and the change. */
async function updateIntegration(tx: Transaction, id: string, input: z.infer<typeof updateBody>): Promise<Integration> {
  const integration = await lockIntegration(tx, id)
  if (!integration) throw notFound('Integration')
  const provider = findProvider(integration.provider)
  const { clientId, clientSecret, baseUrl, ...changes } = input
  const allowPrivateNetwork = changes.allowPrivateNetwork ?? integration.allowPrivateNetwork

  const next: Partial<Integration> = { ...changes }
  // Also checked when only the switch is turned off: a plain http address depends on it.
  const address = normaliseAddress(baseUrl || integration.baseUrl, allowPrivateNetwork)
  const moved = address !== integration.baseUrl
  if (moved) {
    // Everyone's tokens would otherwise be sent to the new server.
    if ((await tx.$count(connections, eq(connections.integrationId, id))) > 0) {
      throw new ApiError(400, 'in_use', 'The address cannot change while there are connections. Add the new server separately.')
    }
    next.baseUrl = address
    next.config = {}
    next.secrets = null
  }

  if (!provider.app && (clientId !== undefined || clientSecret)) {
    const current: IntegrationConfig = moved ? {} : integration.config
    const wanted = clientId ?? current.clientId ?? ''
    if (wanted === '') {
      next.config = {}
      next.secrets = null
    } else if (clientSecret) {
      next.config = { clientId: wanted }
      next.secrets = sealIntegration(id, { clientSecret })
    } else if (wanted !== current.clientId || !integration.secrets) {
      throw new ApiError(400, 'invalid_request', 'Enter the client secret that belongs to this client ID.')
    }
  }
  if (!Object.keys(next).length) return integration

  const [updated] = await tx.update(integrations).set(next).where(eq(integrations.id, id)).returning()
  const newClient = updated.config.clientId !== integration.config.clientId
  if (moved || newClient) await cancelAttempts(tx, id, { moved })
  if (newClient) {
    await expireSignIns(tx, id, 'oauth', 'An administrator changed how Sprout signs in to this service.')
  }
  return updated
}

export const integrationRoutes = new Hono<AppEnv>()
  .use(requireAdmin)

  .get('/', async (c) => {
    const rows = await db.select().from(integrations).orderBy(integrations.createdAt)
    return c.json({
      encryption: { enabled: integrationsEnabled(), previousKey: await previousKeyStatus() },
      /** False when PUBLIC_URL has to be set before anyone can sign in through a provider. */
      hasPublicAddress: returnOrigin(c) !== null,
      providers: listProviders().map(({ id, name, defaultUrl, oauth, app }) => ({
        id,
        name,
        defaultUrl,
        /** Whether signing in needs an OAuth application registered by hand, or an app Sprout can create. */
        signIn: app ? 'app' : oauth ? 'oauth' : null,
      })),
      integrations: await Promise.all(rows.map((row) => show(c, row))),
    })
  })

  .post('/', jsonBody(createBody), async (c) => {
    requireKey()
    const input = c.req.valid('json')
    const provider = listProviders().find((candidate) => candidate.id === input.provider)
    if (!provider) throw new ApiError(400, 'invalid_request', 'Choose a service.')
    const allowPrivateNetwork = input.allowPrivateNetwork ?? false
    const address = input.baseUrl || provider.defaultUrl
    if (!address) throw new ApiError(400, 'invalid_request', `Enter the address of the ${provider.name} server.`)
    if (Boolean(input.clientId) !== Boolean(input.clientSecret)) {
      throw new ApiError(400, 'invalid_request', 'Enter both the client ID and the client secret, or neither.')
    }

    // Chosen here rather than by the database, because the encrypted secrets are bound to it.
    const id = randomUUID()
    try {
      const [integration] = await db
        .insert(integrations)
        .values({
          id,
          provider: provider.id,
          name: input.name,
          baseUrl: normaliseAddress(address, allowPrivateNetwork),
          allowPrivateNetwork,
          enabled: input.enabled ?? true,
          actionsEnabled: input.actionsEnabled ?? null,
          config: input.clientId ? { clientId: input.clientId } : {},
          secrets: input.clientSecret ? sealIntegration(id, { clientSecret: input.clientSecret }) : null,
        })
        .returning()
      return c.json(await show(c, integration), 201)
    } catch (error) {
      if (isUniqueViolation(error)) throw alreadyAdded()
      throw error
    }
  })

  .patch('/:id', jsonBody(updateBody), async (c) => {
    requireKey()
    const { id } = await findIntegration(c.req.param('id'))
    const input = c.req.valid('json')
    try {
      return c.json(await show(c, await db.transaction((tx) => updateIntegration(tx, id, input))))
    } catch (error) {
      if (isUniqueViolation(error)) throw alreadyAdded()
      throw error
    }
  })

  /** Removes the integration and every connection to it. */
  .delete('/:id', async (c) => {
    const integration = await findIntegration(c.req.param('id'))
    await db.transaction(async (tx) => {
      const shown = await tx.select({ workspaceId: repositories.workspaceId }).from(repositories).where(eq(repositories.integrationId, integration.id))
      const used = await tx
        .select({ workspaceId: agentRuns.workspaceId })
        .from(agentRunRepositories)
        .innerJoin(agentRuns, eq(agentRuns.id, agentRunRepositories.runId))
        .where(eq(agentRunRepositories.integrationId, integration.id))
      await tx.delete(integrations).where(eq(integrations.id, integration.id))
      await lockHeads(tx, [...shown, ...used].map(({ workspaceId }) => workspaceId))
    })
    return c.body(null, 204)
  })

  /** What the GitHub App lacks for pull requests: made by an older version, it may only read and hears of nothing. */
  .get('/:id/app-status', async (c) => {
    requireKey()
    const integration = await findIntegration(c.req.param('id'))
    const provider = findProvider(integration.provider)
    if (!provider.app || !integration.config.appId) throw notFound('App')
    const client = new ProviderClient(provider, integration)
    const app = appCredentials(integration)
    forgetAppAnswers(integration.id)
    const missing = await provider.app.missing(client, app).catch(asApiError)
    const connected = await db
      .selectDistinct({ installationId: sql<string>`${connections.config} ->> 'installationId'`, accountName: connections.accountName })
      .from(connections)
      .where(and(eq(connections.integrationId, integration.id), eq(connections.method, 'app')))
    const accounts = await Promise.all(
      connected.map(async ({ installationId, accountName }) => {
        const installation = await provider.app!.installation(client, app, installationId).catch(asApiError)
        return { name: accountName, waiting: installation ? provider.app!.unapproved(installation.permissions) : [] }
      }),
    )
    return c.json({
      ...missing,
      /** Without one, changes are only noticed by looking every few minutes. */
      hasWebhook: openIntegration(integration).webhookSecret !== undefined,
      /** Accounts it is installed on that have not approved everything yet. */
      accounts: accounts.filter(({ waiting }) => waiting.length > 0),
      settingsUrl: integration.config.appUrl ?? null,
    })
  })

  /** Checks the address answers like the provider, and that a GitHub App's key is accepted. */
  .post('/:id/test', async (c) => {
    requireKey()
    const integration = await findIntegration(c.req.param('id'))
    const provider = findProvider(integration.provider)
    const client = new ProviderClient(provider, integration)
    try {
      await provider.probe(client)
      const hasApp = provider.app && integration.config.appId
      if (hasApp) await provider.app!.checkApp(client, appCredentials(integration))
      // Shows that the stored secret can still be read; providers offer no way to test one on its own.
      else openIntegration(integration)
      const { host } = new URL(integration.baseUrl)
      return c.json({ ok: true, message: hasApp ? `Reached ${host}, and the GitHub App works.` : `Reached ${host}.` })
    } catch (error) {
      if (error instanceof ProviderError) return c.json({ ok: false, message: error.message })
      return asApiError(error)
    }
  })

const alreadyAdded = () => new ApiError(400, 'already_added', 'That server has already been added.')
