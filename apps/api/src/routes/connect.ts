/**
 * Connecting by signing in at the provider.
 *
 *  1. `POST /api/connections/authorize` records an attempt and answers with the provider's address.
 *  2. The provider sends the browser back to `/api/connect/<integration id>/callback`.
 *  3. The code is swapped for tokens, which are tried out and saved.
 *
 * The return addresses are page navigations, not API calls, so problems are reported by
 * redirecting to the settings page with an `error` code for it to explain.
 */
import { randomBytes } from 'node:crypto'
import { and, eq } from 'drizzle-orm'
import type { Context } from 'hono'
import { Hono } from 'hono'
import { z } from 'zod'
import { type AppEnv, type Auth, readAuth, requireSession } from '../auth.ts'
import { type Attempt, startAttempt, takeAttempt } from '../connections/attempts.ts'
import { ProviderError } from '../connections/client.ts'
import { type ConnectionSecrets, type Integration, loadConnection, openIntegration, requireKey } from '../connections/credentials.ts'
import { type Tokens, authorizationUrl, callbackAddress, requestTokens, returnOrigin } from '../connections/oauth.ts'
import type { Provider } from '../connections/registry.ts'
import {
  DifferentAccountError,
  type Owner,
  createConnection,
  enabledIntegration,
  managedConnection,
  ownerBody,
  replaceCredentials,
  requireManager,
  usableMethods,
  verifyCredentials,
} from '../connections/service.ts'
import { db } from '../db/client.ts'
import { connections, workspaceMembers } from '../db/schema.ts'
import { ApiError, jsonBody } from '../http.ts'
import { LIMITS, countAttempt } from '../rate-limit.ts'
import { createApp, offerInstallations } from './github-app.ts'

/** Why connecting did not work. The settings pages turn each into a sentence. */
export type ConnectErrorCode = 'expired' | 'denied' | 'failed' | 'unreachable' | 'different_account' | 'not_owner'

const authorizeBody = z.object({
  integrationId: z.string(),
  owner: ownerBody,
  /** Set to sign in again for an existing connection. */
  connectionId: z.string().optional(),
})

/** Mounted at `/connections`, beside the rest of them. */
export const authorizeRoutes = new Hono<AppEnv>().post('/authorize', jsonBody(authorizeBody), async (c) => {
  const input = c.req.valid('json')
  const { auth } = c.var
  requireManager(auth, input.owner)
  requireKey()
  countAttempt(c, LIMITS.connectPerUser, auth.user.id)
  const { integration, provider } = await enabledIntegration(input.integrationId)

  // A workspace never uses one person's sign-in: it would act as them, and stop when they leave.
  const method = input.owner === 'personal' ? 'oauth' : 'app'
  const origin = returnOrigin(c)
  if (!origin || !usableMethods(provider, integration, input.owner, true).includes(method)) {
    throw new ApiError(400, 'invalid_request', `Signing in to ${integration.name} has not been set up.`)
  }
  if (input.connectionId !== undefined) {
    const { connection } = await managedConnection(auth, input.connectionId)
    if (connection.integrationId !== integration.id || connection.ownerType !== input.owner || connection.method !== method) {
      throw new ApiError(400, 'invalid_request', 'That connection does not sign in this way.')
    }
  }

  const codeVerifier = randomBytes(32).toString('base64url')
  const redirectUri = callbackAddress(origin, integration.id)
  const { state } = await startAttempt({
    purpose: method === 'oauth' ? 'connect' : 'install',
    integrationId: integration.id,
    userId: auth.user.id,
    ownerType: input.owner,
    workspaceId: input.owner === 'workspace' ? auth.workspace.id : null,
    connectionId: input.connectionId ?? null,
    codeVerifier,
    redirectUri,
  })
  return c.json({ redirectTo: authorizationUrl(provider, integration, { state, codeVerifier, redirectUri }) })
})

const PERSONAL_PAGE = '/account/connected-accounts'
const WORKSPACE_PAGE = '/settings/integrations'
const ADMIN_PAGE = '/admin/integrations'

const back = (c: Context, page: string, result: Record<string, string>) =>
  c.redirect(`${page}?${new URLSearchParams(result)}`, 302)

/** Reads who came back, and what they were doing. Null when this is not theirs to finish. */
async function returning(c: Context): Promise<{ auth: Auth; attempt: Attempt } | null> {
  const auth = await readAuth(c)
  // Finished only in the browser of the person who started it, or a link could connect someone else's account.
  if (!auth?.sessionId) return null
  const attempt = await takeAttempt(c.req.query('state') ?? '', c.req.param('integrationId') ?? '', auth.user.id)
  return attempt && { auth, attempt }
}

async function ownsWorkspace(userId: string, workspaceId: string) {
  const [membership] = await db
    .select({ role: workspaceMembers.role })
    .from(workspaceMembers)
    .where(and(eq(workspaceMembers.userId, userId), eq(workspaceMembers.workspaceId, workspaceId)))
  return membership?.role === 'owner'
}

function errorCode(error: unknown): ConnectErrorCode {
  if (error instanceof DifferentAccountError) return 'different_account'
  if (error instanceof ProviderError) {
    console.error('Connecting:', error.message)
    return error.kind === 'rejected' || error.status !== null ? 'failed' : 'unreachable'
  }
  console.error('Connecting:', error)
  return 'failed'
}

export const connectRoutes = new Hono()
  /** Where a provider sends people after they sign in. */
  .get('/:integrationId/callback', async (c) => {
    const found = await returning(c)
    // Creating an app comes back to its own address below.
    if (!found || found.attempt.purpose === 'create-app') return back(c, PERSONAL_PAGE, { error: 'expired' })
    const { auth, attempt } = found
    const page = attempt.ownerType === 'workspace' ? WORKSPACE_PAGE : PERSONAL_PAGE
    const fail = (code: ConnectErrorCode) => back(c, page, { error: code })

    // The person cancelled at the provider, or it turned them away.
    if (c.req.query('error')) return fail('denied')
    const code = c.req.query('code')
    if (!code) return fail('failed')

    try {
      requireKey()
      const { integration, provider } = await enabledIntegration(attempt.integrationId)
      const tokens = await requestTokens(provider, integration, openIntegration(integration), {
        grant_type: 'authorization_code',
        code,
        redirect_uri: attempt.redirectUri ?? '',
        code_verifier: attempt.codeVerifier ?? '',
      })
      const secrets: ConnectionSecrets = {
        accessToken: tokens.accessToken,
        refreshToken: tokens.refreshToken,
        redirectUri: attempt.redirectUri ?? undefined,
      }

      if (attempt.purpose === 'install') {
        // They may have lost the role, or opened another workspace, while they were away.
        if (!attempt.workspaceId || !(await ownsWorkspace(auth.user.id, attempt.workspaceId))) return fail('not_owner')
        return back(c, page, { setup: await offerInstallations(attempt, secrets) })
      }
      return back(c, page, { connected: await saveSignIn(auth, attempt, integration, provider, secrets, tokens) })
    } catch (error) {
      return fail(errorCode(error))
    }
  })

  /** Where GitHub sends an administrator after they create the app. */
  .get('/:integrationId/app-created', async (c) => {
    const found = await returning(c)
    if (!found || !found.auth.isAdmin || found.attempt.purpose !== 'create-app') {
      return back(c, ADMIN_PAGE, { error: 'expired' })
    }
    const code = c.req.query('code')
    if (!code) return back(c, ADMIN_PAGE, { error: 'denied' })
    try {
      requireKey()
      await createApp(found.attempt.integrationId, code)
      return back(c, ADMIN_PAGE, { created: found.attempt.integrationId })
    } catch (error) {
      return back(c, ADMIN_PAGE, { error: errorCode(error) })
    }
  })

/** Saves someone's own sign-in, as a new connection or in place of the one it renews. */
async function saveSignIn(
  auth: Auth,
  attempt: Attempt,
  integration: Integration,
  provider: Provider,
  secrets: ConnectionSecrets,
  tokens: Tokens,
) {
  requireSession(auth)
  const credentials = {
    ...(await verifyCredentials(provider, integration, 'oauth', secrets)),
    scopes: tokens.scopes,
    expiresAt: tokens.expiresAt,
  }
  // Signing in twice with one account renews the first connection instead of adding a second.
  const existing = attempt.connectionId
    ? (await loadConnection(attempt.connectionId))?.connection
    : (
        await db
          .select()
          .from(connections)
          .where(
            and(
              eq(connections.integrationId, integration.id),
              eq(connections.userId, auth.user.id),
              eq(connections.method, 'oauth'),
              eq(connections.accountId, credentials.accountId ?? ''),
            ),
          )
      )[0]
  if (existing) {
    await replaceCredentials(existing, credentials)
    return existing.id
  }
  const owner = { type: 'personal' as Owner, userId: auth.user.id, workspaceId: auth.workspace.id }
  return createConnection(integration, owner, credentials)
}
