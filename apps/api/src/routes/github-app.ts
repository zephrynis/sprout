/**
 * Setting up a GitHub App: creating it from Sprout, and connecting a workspace to an account it
 * is installed on.
 *
 * GitHub warns that the installation id it sends back after installing can be forged, so Sprout
 * ignores it. A workspace owner signs in to GitHub instead, and is offered only installations
 * and repositories they can reach themselves. Otherwise any member of an organisation could
 * connect it here and expose repositories they are not allowed to see.
 */
import { randomUUID } from 'node:crypto'
import { and, eq, sql } from 'drizzle-orm'
import { Hono } from 'hono'
import { z } from 'zod'
import { type AppEnv, requireAdmin, requireSession } from '../auth.ts'
import { type Attempt, cancelAttempts, claimChoice, findChoice, startAttempt } from '../connections/attempts.ts'
import { ProviderClient, ProviderError } from '../connections/client.ts'
import {
  type Connection,
  type ConnectionSecrets,
  type Integration,
  appCredentials,
  forgetAppToken,
  openAttempt,
  openIntegration,
  requireKey,
  sealAttempt,
  sealIntegration,
} from '../connections/credentials.ts'
import { savingFor } from '../connections/lock.ts'
import { callbackAddress, returnOrigin } from '../connections/oauth.ts'
import { type AppSupport, type Provider, findProvider } from '../connections/registry.ts'
import {
  DifferentAccountError,
  asApiError,
  createConnection,
  replaceCredentials,
  requireManager,
  showConnection,
} from '../connections/service.ts'
import { type Database, db } from '../db/client.ts'
import { connections, integrations } from '../db/schema.ts'
import { ApiError, jsonBody, notFound } from '../http.ts'
import { classifyAddress } from '../outbound.ts'
import { hideUncovered } from '../pulls/repositories.ts'
import { LIMITS, countAttempt } from '../rate-limit.ts'
import { isUniqueViolation } from './auth.ts'
import { expireSignIns, findIntegration } from './integrations.ts'

// ---------------------------------------------------------------------------
// Creating the app, for administrators

const createAppBody = z.object({
  /** The organisation that will own the app. Empty: the administrator's own account. */
  organization: z.string().trim().max(100).regex(/^[a-zA-Z0-9-]*$/, 'Enter the name from the organisation\'s address.').optional(),
  /** Whether accounts other than the owner may install it. */
  public: z.boolean(),
})

/** GitHub refuses to create an app whose webhook address it cannot reach. */
function isReachableFromInternet(origin: string) {
  const { protocol, hostname } = new URL(origin)
  const host = hostname.replace(/^\[|\]$/g, '')
  if (protocol !== 'https:' || host === 'localhost' || /\.(local|localhost|internal|lan|home\.arpa)$/.test(host)) return false
  if (/^[\d.]+$/.test(host) || host.includes(':')) return classifyAddress(host) === 'public'
  return host.includes('.')
}

/** Mounted at `/admin/integrations`. */
export const createAppRoutes = new Hono<AppEnv>()
  .use(requireAdmin)
  /** The form for the administrator's browser to post to GitHub, which then shows the app to confirm. */
  .post('/:id/github-app', jsonBody(createAppBody), async (c) => {
    requireKey()
    const integration = await findIntegration(c.req.param('id'))
    const { app } = findProvider(integration.provider)
    if (!app) throw new ApiError(400, 'invalid_request', `${integration.name} does not use an app.`)
    const origin = returnOrigin(c)
    if (!origin) throw new ApiError(400, 'public_url_missing', 'Set PUBLIC_URL for the API first.')

    const input = c.req.valid('json')
    const { state } = await startAttempt(integration, {
      purpose: 'create-app',
      userId: c.var.auth.user.id,
    })
    return c.json(
      app.creation({
        baseUrl: integration.baseUrl,
        organization: input.organization || undefined,
        state,
        public: input.public,
        homepage: origin,
        redirectUrl: `${origin}/api/connect/${integration.id}/app-created`,
        callbackUrl: callbackAddress(origin, integration.id),
        webhookUrl: isReachableFromInternet(origin) ? `${origin}/api/webhooks/${integration.id}` : null,
      }),
    )
  })

/** Finishes creating the app: swaps GitHub's code for its details and stores them. */
export async function createApp(integration: Integration, code: string) {
  const provider = findProvider(integration.provider)
  const registered = await provider.app!.register(new ProviderClient(provider, integration), code)
  await savingFor(integration, null, async (tx) => {
    await tx
      .update(integrations)
      .set({ config: registered.config, secrets: sealIntegration(integration.id, registered.secrets) })
      .where(eq(integrations.id, integration.id))
    // Whoever used an earlier app, or was about to, has to sign in to this one.
    const reason = 'An administrator replaced the GitHub App.'
    await cancelAttempts(tx, integration.id, { moved: false })
    await expireSignIns(tx, integration.id, 'oauth', reason)
    await expireSignIns(tx, integration.id, 'app', reason)
  })
}

// ---------------------------------------------------------------------------
// Connecting a workspace

/** Keeps the person's own token, encrypted, while they choose. Returns the id of the choice. */
export async function offerInstallations(attempt: Attempt, integration: Integration, secrets: ConnectionSecrets) {
  const id = randomUUID()
  await startAttempt(integration, {
    id,
    purpose: 'choose',
    userId: attempt.userId,
    ownerType: attempt.ownerType,
    workspaceId: attempt.workspaceId,
    connectionId: attempt.connectionId,
    secrets: sealAttempt(id, secrets),
  })
  return id
}

interface Choice {
  attempt: Attempt
  integration: Integration
  provider: Provider
  app: AppSupport
  /** Signed in as the person choosing. */
  client: ProviderClient
  token: string
}

async function openChoice(c: { var: AppEnv['Variables'] }, id: string): Promise<Choice> {
  const { auth } = c.var
  requireManager(auth, 'workspace')
  requireKey()
  const found = z.uuid().safeParse(id).success ? await findChoice(id, auth.user.id, auth.workspace.id) : null
  if (!found?.attempt.secrets) throw notFound('Setup')
  const { attempt, integration } = found
  if (!integration.enabled) throw notFound('Integration')
  const provider = findProvider(integration.provider)
  if (!provider.app) throw notFound('Setup')
  const { accessToken } = openAttempt(attempt.id, found.attempt.secrets)
  return {
    attempt,
    integration,
    provider,
    app: provider.app,
    client: new ProviderClient(provider, integration, accessToken),
    token: accessToken,
  }
}

/** The connection this choice would change: the one being reconnected, or one to the same installation. */
async function connectionFor(database: Database, { attempt }: Choice, installationId: string) {
  const [existing] = await database
    .select()
    .from(connections)
    .where(
      attempt.connectionId
        ? eq(connections.id, attempt.connectionId)
        : and(
            eq(connections.integrationId, attempt.integrationId),
            eq(connections.workspaceId, attempt.workspaceId!),
            eq(connections.method, 'app'),
            eq(sql`${connections.config} ->> 'installationId'`, installationId),
          ),
    )
  return existing as Connection | undefined
}

/** What to save: the chosen repositories, and any that another owner chose and this one cannot see. */
function withKept(existing: Connection | undefined, installationId: string, chosen: string[], visible: Set<string>) {
  // They are not this person's to remove.
  const kept =
    existing?.config.installationId === installationId
      ? (existing.config.repositoryIds ?? []).filter((id) => !visible.has(id))
      : []
  return [...new Set([...chosen, ...kept])]
}

const chooseBody = z.object({
  installationId: z.string().regex(/^\d+$/),
  // GitHub limits a token to 500 named repositories.
  repositoryIds: z.array(z.string().regex(/^\d+$/)).min(1).max(500),
})

/** Mounted at `/connections/setup`. */
export const installationRoutes = new Hono<AppEnv>()
  .use(async (c, next) => {
    requireSession(c.var.auth)
    await next()
  })

  /** The accounts the app is installed on that this person can reach. */
  .get('/:id', async (c) => {
    const { app, client, integration } = await openChoice(c, c.req.param('id'))
    const installations = await app.installations(client).catch(asApiError)
    return c.json({
      integration: { id: integration.id, name: integration.name, provider: integration.provider },
      installations: installations.map(({ id, accountName, suspended }) => ({ id, accountName, suspended })),
      installUrl: app.installUrl(integration.baseUrl, integration.config.appSlug ?? ''),
    })
  })

  /** The repositories in one of them that this person can see, and which are already connected. */
  .get('/:id/installations/:installationId', async (c) => {
    const choice = await openChoice(c, c.req.param('id'))
    const installationId = c.req.param('installationId')
    if (!/^\d+$/.test(installationId)) throw notFound('Installation')
    const list = await choice.app.installationRepositories(choice.client, installationId).catch(asApiError)
    const chosen = new Set((await connectionFor(db, choice, installationId))?.config.repositoryIds)
    return c.json({ ...list, selected: list.repositories.filter(({ id }) => chosen.has(id)).map(({ id }) => id) })
  })

  /** Connects the workspace to the chosen repositories. */
  .post('/:id', jsonBody(chooseBody), async (c) => {
    countAttempt(c, LIMITS.connectPerUser, c.var.auth.user.id)
    const choice = await openChoice(c, c.req.param('id'))
    const { attempt, app, client, integration, provider } = choice
    const input = c.req.valid('json')

    // Asked again here, with the person's own token: what the browser sent proves nothing.
    const installation = (await app.installations(client).catch(asApiError)).find(({ id }) => id === input.installationId)
    if (!installation) throw notFound('Installation')
    const visible = await app.installationRepositories(client, installation.id).catch(asApiError)
    const visibleIds = new Set(visible.repositories.map(({ id }) => id))
    if (!input.repositoryIds.every((id) => visibleIds.has(id))) throw notFound('Repository')

    const existing = await connectionFor(db, choice, installation.id)
    const repositoryIds = withKept(existing, installation.id, input.repositoryIds, visibleIds)
    if (repositoryIds.length > 500) throw new ApiError(400, 'too_many', 'Choose at most 500 repositories.')
    const config = { installationId: installation.id, repositoryIds }

    try {
      // Tried before saving, so a suspended installation is reported here.
      await app.installationToken(new ProviderClient(provider, integration), appCredentials(integration), {
        ...config,
        granted: installation.permissions,
      })
    } catch (error) {
      return asApiError(error)
    }
    const credentials = {
      method: 'app' as const,
      secrets: null,
      accountId: installation.accountId,
      accountName: installation.accountName,
      config,
    }
    const connectionId = await savingFor(integration, 'app', async (tx) => {
      if (!(await claimChoice(tx, attempt.id))) throw notFound('Setup')
      const current = await connectionFor(tx, choice, installation.id)
      // Another owner may have saved while GitHub was answering. Never drop what they chose unseen.
      const wanted = withKept(current, installation.id, input.repositoryIds, visibleIds)
      if (wanted.join() !== repositoryIds.join()) {
        throw new ApiError(409, 'choice_changed', 'Someone else changed the repositories in the meantime. Try again.')
      }
      if (!current) {
        const owner = { type: 'workspace' as const, userId: attempt.userId, workspaceId: attempt.workspaceId! }
        return createConnection(tx, integration, owner, credentials)
      }
      try {
        await replaceCredentials(tx, current.id, credentials)
        await hideUncovered(tx, current.id, repositoryIds)
      } catch (error) {
        if (!(error instanceof DifferentAccountError)) throw error
        throw new ApiError(
          400,
          'different_account',
          `This connection is to ${current.accountName}. To connect ${installation.accountName}, add a new one.`,
        )
      }
      return current.id
    }).catch((error: unknown) => {
      if (!isUniqueViolation(error)) throw error
      throw new ApiError(400, 'already_connected', `The workspace already has a connection to ${installation.accountName}.`)
    })
    forgetAppToken(connectionId)
    await cancelSignIn(choice)
    return c.json(await showConnection(connectionId), 201)
  })

/** The person's own token has done its job. If cancelling it fails, it still ends within hours. */
async function cancelSignIn({ integration, provider, token }: Choice) {
  try {
    const { clientSecret } = openIntegration(integration)
    if (!integration.config.clientId || !clientSecret) return
    const app = { clientId: integration.config.clientId, clientSecret }
    await provider.oauth?.revoke?.(new ProviderClient(provider, integration), app, token)
  } catch (error) {
    if (!(error instanceof ProviderError)) throw error
  }
}
