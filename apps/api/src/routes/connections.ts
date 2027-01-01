/**
 * A person's and a workspace's connections to outside services. Everything here needs a browser
 * session: a leaked API token must not be able to add, change or read them.
 */
import { eq, sql } from 'drizzle-orm'
import { Hono } from 'hono'
import { z } from 'zod'
import { type AppEnv, requireSession } from '../auth.ts'
import { ProviderClient, ProviderError } from '../connections/client.ts'
import {
  type LoadedConnection,
  checkConnection,
  currentToken,
  forgetAppToken,
  integrationsEnabled,
  openIntegration,
  requireKey,
  useConnection,
} from '../connections/credentials.ts'
import { lockIntegration, savingFor } from '../connections/lock.ts'
import { returnOrigin } from '../connections/oauth.ts'
import { type Method, findProvider } from '../connections/registry.ts'
import {
  DifferentAccountError,
  accessBody,
  accessConfig,
  asApiError,
  connectionBody,
  connectionSummary,
  createConnection,
  enabledIntegration,
  findConnections,
  managedConnection,
  ownerBody,
  replaceCredentials,
  requireManager,
  showConnection,
  usableMethods,
  verifyCredentials,
} from '../connections/service.ts'
import { db } from '../db/client.ts'
import { connections, integrations } from '../db/schema.ts'
import { ApiError, jsonBody, notFound } from '../http.ts'
import { shownThrough } from '../pulls/repositories.ts'
import { LIMITS, countAttempt } from '../rate-limit.ts'

const name = z.string().trim().min(1).max(100)
// Tokens are printable and have no spaces; anything else is a mistake in copying, or an attempt to add headers.
const token = z.string().trim().min(1).max(4096).regex(/^[\x21-\x7e]+$/, 'That does not look like a token.')

const createBody = z.object({ integrationId: z.string(), owner: ownerBody, token, name: name.optional(), access: accessBody.optional() })
const updateBody = z.object({ name, token, access: accessBody }).partial()

export const connectionRoutes = new Hono<AppEnv>()
  .use(async (c, next) => {
    requireSession(c.var.auth)
    await next()
  })

  /** What can be connected, and how. */
  .get('/integrations', async (c) => {
    if (!integrationsEnabled()) return c.json({ enabled: false, integrations: [] })
    const rows = await db.select().from(integrations).where(eq(integrations.enabled, true)).orderBy(integrations.createdAt)
    const hasAddress = returnOrigin(c) !== null
    return c.json({
      enabled: true,
      integrations: rows.map((integration) => {
        const provider = findProvider(integration.provider)
        return {
          id: integration.id,
          provider: provider.id,
          name: integration.name,
          baseUrl: integration.baseUrl,
          methods: {
            personal: usableMethods(provider, integration, 'personal', hasAddress),
            workspace: usableMethods(provider, integration, 'workspace', hasAddress),
          },
          token: {
            url: provider.token.url(integration.baseUrl, false),
            permissions: provider.token.permissions,
            /** For a person's own token that Sprout may also act with. */
            actUrl: provider.token.url(integration.baseUrl, true),
            actPermissions: provider.token.actPermissions,
            hint: provider.token.hint,
          },
          signInWarning: provider.oauth?.warning ?? null,
        }
      }),
    })
  })

  .get('/', async (c) => {
    const owner = ownerBody.safeParse(c.req.query('owner'))
    if (!owner.success) throw new ApiError(400, 'invalid_request', 'owner: must be personal or workspace.')
    const { auth } = c.var
    const canManage = owner.data === 'personal' || auth.role === 'owner'
    // Those are for repositories, which guests do not see.
    const rows = auth.role === 'guest' && owner.data === 'workspace' ? [] : await findConnections(auth, 'code', owner.data)
    return c.json(rows.map((row) => (canManage ? connectionBody(row, row.createdBy) : connectionSummary(row))))
  })

  /** Adds a connection with a token, once it has been shown to work. */
  .post('/', jsonBody(createBody), async (c) => {
    const input = c.req.valid('json')
    const { auth } = c.var
    requireManager(auth, input.owner)
    requireKey()
    countAttempt(c, LIMITS.connectPerUser, auth.user.id)
    const { integration, provider } = await enabledIntegration(input.integrationId)
    if (!usableMethods(provider, integration, input.owner, false).includes('token')) {
      throw new ApiError(400, 'invalid_request', `${integration.name} cannot be connected with a token.`)
    }
    const credentials = await verifyCredentials(provider, integration, 'token', { accessToken: input.token }).catch(refusedToken)
    if (input.owner === 'personal') credentials.config = accessConfig(input.access)
    const owner = { type: input.owner, userId: auth.user.id, workspaceId: auth.workspace.id }
    const id = await savingFor(integration, 'token', (tx) => createConnection(tx, integration, owner, credentials, input.name))
    return c.json(await showConnection(id), 201)
  })

  /** Renames a connection, or replaces its token. */
  .patch('/:id', jsonBody(updateBody), async (c) => {
    const { connection, integration, provider } = await managedConnection(c.var.auth, c.req.param('id'))
    const input = c.req.valid('json')
    if (input.access !== undefined) {
      if (connection.ownerType !== 'personal') throw new ApiError(400, 'invalid_request', 'Only your own account can act.')
      await db
        .update(connections)
        .set({ config: sql`${connections.config} || ${JSON.stringify(accessConfig(input.access))}::jsonb` })
        .where(eq(connections.id, connection.id))
    }
    if (input.token !== undefined) {
      if (connection.method !== 'token') throw new ApiError(400, 'invalid_request', 'This connection does not use a token.')
      requireKey()
      countAttempt(c, LIMITS.connectPerUser, c.var.auth.user.id)
      const credentials = await verifyCredentials(provider, integration, 'token', { accessToken: input.token }).catch(refusedToken)
      // A new token does not change what it is for.
      credentials.config = accessConfig(input.access ?? connection.config.access)
      try {
        await savingFor(integration, 'token', (tx) => replaceCredentials(tx, connection.id, credentials))
      } catch (error) {
        if (!(error instanceof DifferentAccountError)) throw error
        throw new ApiError(
          400,
          'different_account',
          `That token belongs to ${credentials.accountName}, not ${connection.accountName}. To use it, add a new connection.`,
        )
      }
    }
    if (input.name !== undefined) await db.update(connections).set({ name: input.name }).where(eq(connections.id, connection.id))
    return c.json(await showConnection(connection.id))
  })

  /** Checks now. The answer is the connection with its new status. */
  .post('/:id/test', async (c) => {
    const { connection } = await managedConnection(c.var.auth, c.req.param('id'))
    requireKey()
    countAttempt(c, LIMITS.testConnectionPerUser, c.var.auth.user.id)
    await checkConnection(connection.id)
    return c.json(await showConnection(connection.id))
  })

  /** Repositories the connection can reach. */
  .get('/:id/repositories', async (c) => {
    const { connection, provider } = await managedConnection(c.var.auth, c.req.param('id'))
    const { code } = provider
    if (!code) throw notFound('Repository list')
    countAttempt(c, LIMITS.testConnectionPerUser, c.var.auth.user.id)
    const list = await useConnection(connection.id, (client) =>
      code.listRepositories(client, connection.method as Method),
    ).catch(asApiError)
    return c.json({
      ...list,
      /** Those whose pull requests the workspace shows. */
      shown: connection.ownerType === 'workspace' ? await shownThrough(connection.id) : [],
    })
  })

  /** Disconnects, first asking the provider to cancel a sign-in where it can. */
  .delete('/:id', async (c) => {
    const loaded = await managedConnection(c.var.auth, c.req.param('id'))
    const revoked = await revoke(loaded)
    await db.transaction(async (tx) => {
      // Deleting a connection also deletes the attempts to renew it, which someone may be finishing now.
      await lockIntegration(tx, loaded.integration.id)
      await tx.delete(connections).where(eq(connections.id, loaded.connection.id))
    })
    forgetAppToken(loaded.connection.id)
    return c.json({
      /** Whether the provider has cancelled the access. If not, `manageUrl` is where to remove it by hand. */
      revoked,
      manageUrl: revoked ? null : manageUrl(loaded),
    })
  })

function refusedToken(error: unknown): never {
  if (error instanceof ProviderError && error.kind === 'rejected') {
    throw new ApiError(400, 'token_refused', 'That token was not accepted. Check that it was copied in full and has not expired.')
  }
  return asApiError(error)
}

/** Only sign-ins are cancelled. A pasted token may be in use elsewhere, and an installed app belongs to its account. */
async function revoke(loaded: LoadedConnection) {
  const { connection, integration, provider } = loaded
  if (connection.method !== 'oauth' || !provider.oauth?.revoke || !integration.config.clientId) return false
  try {
    const { clientSecret } = openIntegration(integration)
    if (!clientSecret) return false
    const app = { clientId: integration.config.clientId, clientSecret }
    await provider.oauth.revoke(new ProviderClient(provider, integration), app, await currentToken(loaded))
    return true
  } catch (error) {
    if (!(error instanceof ProviderError)) throw error
    return false
  }
}

function manageUrl({ connection, integration, provider }: LoadedConnection) {
  if (connection.method === 'token') return provider.token.url(integration.baseUrl, false).replace(/(\/new)?(\?.*)?$/, '')
  if (connection.method === 'app') {
    return provider.app?.manageUrl(integration.baseUrl, connection.config.installationId ?? '') ?? null
  }
  return provider.oauth?.manageUrl(integration.baseUrl) ?? null
}
