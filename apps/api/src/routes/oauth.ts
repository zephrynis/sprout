/**
 * A small OAuth 2.1 authorization server, so apps such as MCP clients can be connected by
 * signing in to Sprout in the browser instead of pasting a token.
 *
 * The flow, as the MCP authorization spec lays it out:
 *  1. The app calls `/api/mcp` with no token and gets a 401 pointing at the metadata below.
 *  2. It registers itself (`POST /api/oauth/register`), then opens `/oauth/authorize` in the
 *     user's browser. That page is part of the web app; it asks the signed-in user to approve.
 *  3. Approval (`POST /api/oauth/authorize`) sends the browser back to the app with a code,
 *     which the app swaps for tokens at `POST /api/oauth/token`.
 *
 * Apps are public clients: they hold no secret, and prove they started the sign-in with PKCE.
 */
import { createHash, randomBytes } from 'node:crypto'
import { and, desc, eq, gt, lt, notExists } from 'drizzle-orm'
import type { Context } from 'hono'
import { Hono } from 'hono'
import { z } from 'zod'
import { type AppEnv, OAUTH_ACCESS_PREFIX, hashToken, requireSession } from '../auth.ts'
import { db } from '../db/client.ts'
import { oauthClients, oauthCodes, oauthGrants, workspaceMembers, workspaces } from '../db/schema.ts'
import { ApiError, jsonBody, notFound } from '../http.ts'
import { LIMITS, type Limit, addressOf, countAttempt } from '../rate-limit.ts'

const REFRESH_PREFIX = 'sprout_ort_'
const CODE_SECONDS = 5 * 60
const ACCESS_SECONDS = 60 * 60
/** An app that is not used for this long has to be connected again. */
const REFRESH_DAYS = 60
const SCOPE = 'workspace'

// ---------------------------------------------------------------------------
// Addresses

/**
 * The address people reach Sprout at, e.g. `https://sprout.example.com`. Set PUBLIC_URL when
 * Sprout sits behind a proxy that hides it; otherwise it is worked out from the request.
 */
export function publicOrigin(c: Context) {
  const configured = process.env.PUBLIC_URL?.trim().replace(/\/+$/, '')
  if (configured) return configured
  const url = new URL(c.req.url)
  const host = c.req.header('x-forwarded-host') ?? c.req.header('host') ?? url.host
  const proto = c.req.header('x-forwarded-proto')?.split(',')[0].trim() ?? url.protocol.slice(0, -1)
  return `${proto}://${host}`
}

const MCP_PATH = '/api/mcp'

/** Where an app finds out how to sign in. Sent with every 401 from the MCP endpoint. */
export const resourceMetadataUrl = (c: Context) =>
  `${publicOrigin(c)}/.well-known/oauth-protected-resource${MCP_PATH}`

/** Discovery documents. Mounted at the root, since their addresses are fixed by the OAuth specs. */
export const wellKnownRoutes = new Hono()
  .get('/oauth-protected-resource/*', (c) => c.json(protectedResource(c)))
  .get('/oauth-protected-resource', (c) => c.json(protectedResource(c)))
  .get('/oauth-authorization-server/*', (c) => c.json(authorizationServer(c)))
  .get('/oauth-authorization-server', (c) => c.json(authorizationServer(c)))

function protectedResource(c: Context) {
  const origin = publicOrigin(c)
  return {
    resource: `${origin}${MCP_PATH}`,
    resource_name: 'Sprout',
    authorization_servers: [origin],
    bearer_methods_supported: ['header'],
    scopes_supported: [SCOPE],
  }
}

function authorizationServer(c: Context) {
  const origin = publicOrigin(c)
  return {
    issuer: origin,
    authorization_endpoint: `${origin}/oauth/authorize`,
    token_endpoint: `${origin}/api/oauth/token`,
    registration_endpoint: `${origin}/api/oauth/register`,
    revocation_endpoint: `${origin}/api/oauth/revoke`,
    response_types_supported: ['code'],
    grant_types_supported: ['authorization_code', 'refresh_token'],
    code_challenge_methods_supported: ['S256'],
    token_endpoint_auth_methods_supported: ['none'],
    revocation_endpoint_auth_methods_supported: ['none'],
    scopes_supported: [SCOPE],
  }
}

// ---------------------------------------------------------------------------
// Redirect addresses

const LOOPBACK = new Set(['localhost', '127.0.0.1', '[::1]'])
const FORBIDDEN_SCHEMES = new Set(['javascript:', 'data:', 'vbscript:', 'file:', 'blob:', 'about:'])

function isLoopback(url: URL) {
  return url.protocol === 'http:' && LOOPBACK.has(url.hostname)
}

/**
 * Where an app may ask to be sent back to: an https address, a plain-http one on this
 * computer, or a custom scheme a desktop app has registered (e.g. `cursor://`).
 */
function isAllowedRedirect(value: string) {
  const url = URL.parse(value)
  if (!url || url.hash) return false
  if (url.protocol === 'https:') return true
  if (url.protocol === 'http:') return isLoopback(url)
  return !FORBIDDEN_SCHEMES.has(url.protocol)
}

/** Exact match, except that apps listening on this computer may use any port (RFC 8252). */
function matchesRedirect(registered: string, requested: string) {
  if (registered === requested) return true
  const a = URL.parse(registered)
  const b = URL.parse(requested)
  if (!a || !b || !isLoopback(a) || !isLoopback(b)) return false
  a.port = ''
  b.port = ''
  return a.href === b.href
}

// ---------------------------------------------------------------------------
// Endpoints apps call directly. No cookies are involved, so these sit outside the CSRF check.

/** An error in the shape OAuth clients expect, rather than the API's usual one. */
function oauthError(c: Context, error: string, description: string, status: 400 | 401 = 400) {
  c.header('Cache-Control', 'no-store')
  return c.json({ error, error_description: description }, status)
}

/** Counts the request; true if this address has made too many. Sets Retry-After when so. */
function overLimit(c: Context, rule: Limit) {
  try {
    countAttempt(c, rule, addressOf(c))
    return false
  } catch (error) {
    if (error instanceof ApiError && error.status === 429) return true
    throw error
  }
}

/** The rate-limit answer in the shape OAuth clients expect. */
const tooMany = (c: Context) =>
  c.json({ error: 'slow_down', error_description: 'Too many requests. Try again shortly.' }, 429)

const registerBody = z.object({
  redirect_uris: z.array(z.string().max(2000)).min(1).max(10),
  client_name: z.string().trim().min(1).max(100).optional(),
})

function newTokens() {
  const accessToken = OAUTH_ACCESS_PREFIX + randomBytes(32).toString('base64url')
  const refreshToken = REFRESH_PREFIX + randomBytes(32).toString('base64url')
  const now = Date.now()
  return {
    accessToken,
    refreshToken,
    row: {
      accessTokenHash: hashToken(accessToken),
      accessExpiresAt: new Date(now + ACCESS_SECONDS * 1000),
      refreshTokenHash: hashToken(refreshToken),
      refreshExpiresAt: new Date(now + REFRESH_DAYS * 24 * 60 * 60 * 1000),
    },
  }
}

function tokenResponse(c: Context, tokens: ReturnType<typeof newTokens>) {
  c.header('Cache-Control', 'no-store')
  return c.json({
    access_token: tokens.accessToken,
    token_type: 'Bearer',
    expires_in: ACCESS_SECONDS,
    refresh_token: tokens.refreshToken,
    scope: SCOPE,
  })
}

/** Reads a posted form; the returned function gives a field's value, or '' if it is missing. */
async function formFields(c: Context) {
  const form: Record<string, unknown> = await c.req.parseBody().catch(() => ({}))
  return (name: string) => {
    const value = form[name]
    return typeof value === 'string' ? value : ''
  }
}

export const oauthPublicRoutes = new Hono()
  /** Dynamic client registration (RFC 7591): an app introduces itself and gets a client id. */
  .post('/register', async (c) => {
    if (overLimit(c, LIMITS.oauthRegisterPerAddress)) return tooMany(c)
    const parsed = registerBody.safeParse(await c.req.json().catch(() => null))
    if (!parsed.success) {
      return oauthError(c, 'invalid_client_metadata', 'Send redirect_uris, and optionally client_name.')
    }
    const { redirect_uris: redirectUris, client_name: name } = parsed.data
    if (!redirectUris.every(isAllowedRedirect)) {
      return oauthError(
        c,
        'invalid_redirect_uri',
        'Redirect URIs must be https, http on localhost, or an app-specific scheme.',
      )
    }

    // Registration is open to anyone, so clear out apps that registered but were never approved.
    await db.delete(oauthClients).where(
      and(
        lt(oauthClients.createdAt, new Date(Date.now() - 24 * 60 * 60 * 1000)),
        notExists(db.select().from(oauthGrants).where(eq(oauthGrants.clientId, oauthClients.id))),
        notExists(db.select().from(oauthCodes).where(eq(oauthCodes.clientId, oauthClients.id))),
      ),
    )

    const [client] = await db
      .insert(oauthClients)
      .values({ name: name ?? 'Unnamed app', redirectUris })
      .returning()
    return c.json(
      {
        client_id: client.id,
        client_name: client.name,
        redirect_uris: client.redirectUris,
        client_id_issued_at: Math.floor(client.createdAt.getTime() / 1000),
        token_endpoint_auth_method: 'none',
        grant_types: ['authorization_code', 'refresh_token'],
        response_types: ['code'],
      },
      201,
    )
  })

  /** Swaps an authorization code for tokens, or a refresh token for a fresh pair. */
  .post('/token', async (c) => {
    if (overLimit(c, LIMITS.oauthTokenPerAddress)) return tooMany(c)
    const field = await formFields(c)

    if (field('grant_type') === 'authorization_code') {
      // Deleting as we look it up makes the code single-use, even for two requests at once.
      const [code] = await db
        .delete(oauthCodes)
        .where(eq(oauthCodes.codeHash, hashToken(field('code'))))
        .returning()
      const challenge = createHash('sha256').update(field('code_verifier')).digest('base64url')
      if (
        !code ||
        code.expiresAt < new Date() ||
        code.clientId !== field('client_id') ||
        code.redirectUri !== field('redirect_uri') ||
        code.codeChallenge !== challenge
      ) {
        return oauthError(c, 'invalid_grant', 'The authorization code is invalid or has expired.')
      }
      const tokens = newTokens()
      await db.insert(oauthGrants).values({
        clientId: code.clientId,
        userId: code.userId,
        workspaceId: code.workspaceId,
        mayStartRuns: code.mayStartRuns,
        ...tokens.row,
      })
      return tokenResponse(c, tokens)
    }

    if (field('grant_type') === 'refresh_token') {
      const tokens = newTokens()
      // Each refresh token works once: using it replaces both tokens.
      const refreshed = await db
        .update(oauthGrants)
        .set(tokens.row)
        .where(
          and(
            eq(oauthGrants.refreshTokenHash, hashToken(field('refresh_token'))),
            gt(oauthGrants.refreshExpiresAt, new Date()),
            ...(field('client_id') ? [eq(oauthGrants.clientId, field('client_id'))] : []),
          ),
        )
        .returning({ id: oauthGrants.id })
      if (refreshed.length === 0) {
        return oauthError(c, 'invalid_grant', 'The refresh token is invalid or has expired.')
      }
      return tokenResponse(c, tokens)
    }

    return oauthError(c, 'unsupported_grant_type', 'Use authorization_code or refresh_token.')
  })

  /** Lets an app disconnect itself (RFC 7009). Always answers 200, whether or not the token existed. */
  .post('/revoke', async (c) => {
    const token = (await formFields(c))('token')
    if (token.startsWith(REFRESH_PREFIX)) {
      await db.delete(oauthGrants).where(eq(oauthGrants.refreshTokenHash, hashToken(token)))
    } else if (token.startsWith(OAUTH_ACCESS_PREFIX)) {
      await db.delete(oauthGrants).where(eq(oauthGrants.accessTokenHash, hashToken(token)))
    }
    return c.body(null, 200)
  })

// ---------------------------------------------------------------------------
// Endpoints the web app calls for the signed-in user

const authorizeRequest = z.object({
  clientId: z.string(),
  redirectUri: z.string().max(2000),
  responseType: z.string(),
  codeChallenge: z.string(),
  codeChallengeMethod: z.string(),
})

const approveBody = authorizeRequest.extend({
  workspaceId: z.uuid(),
  state: z.string().max(2000).optional(),
  /** Whether the app may also start runs of agents. No scope, so an app cannot ask for it: the user has to think of it. */
  mayStartRuns: z.boolean().default(false),
})

const grantBody = z.object({ mayStartRuns: z.boolean() })

/** Checks an app's request to be connected. Problems are shown to the user, not sent to the app. */
async function checkAuthorizeRequest(request: z.infer<typeof authorizeRequest>) {
  const invalid = (message: string) => new ApiError(400, 'invalid_request', message)
  const [client] = z.uuid().safeParse(request.clientId).success
    ? await db.select().from(oauthClients).where(eq(oauthClients.id, request.clientId))
    : []
  if (!client) {
    throw invalid('This app is not registered with Sprout. Try connecting it again from the app.')
  }
  if (!client.redirectUris.some((registered) => matchesRedirect(registered, request.redirectUri))) {
    throw invalid('This request would send you somewhere the app did not register. It has been stopped.')
  }
  if (request.responseType !== 'code') throw invalid('This app asked to sign in a way Sprout does not support.')
  if (request.codeChallengeMethod !== 'S256' || !/^[A-Za-z0-9_-]{43,128}$/.test(request.codeChallenge)) {
    throw invalid('This app did not send the proof Sprout requires (PKCE with S256).')
  }
  return client
}

/** Where the app is sending the user back to, in words: its host, or "this computer". */
function describeRedirect(redirectUri: string) {
  const url = new URL(redirectUri)
  if (isLoopback(url)) return 'an app on this computer'
  if (url.protocol === 'https:') return url.host
  return `the ${url.protocol.slice(0, -1)} app`
}

export const oauthSessionRoutes = new Hono<AppEnv>()
  // An API token or an app's own access must not be able to approve more apps.
  .use(async (c, next) => {
    requireSession(c.var.auth)
    await next()
  })

  /** What the consent page needs to show, once the request has been checked. */
  .post('/authorize/check', jsonBody(authorizeRequest), async (c) => {
    const request = c.req.valid('json')
    const client = await checkAuthorizeRequest(request)
    return c.json({ client: { name: client.name }, returnsTo: describeRedirect(request.redirectUri) })
  })

  /** The user approved: creates a code and says where to send the browser. */
  .post('/authorize', jsonBody(approveBody), async (c) => {
    const { user } = c.var.auth
    const request = c.req.valid('json')
    const client = await checkAuthorizeRequest(request)

    const [membership] = await db
      .select({ workspaceId: workspaceMembers.workspaceId })
      .from(workspaceMembers)
      .where(and(eq(workspaceMembers.userId, user.id), eq(workspaceMembers.workspaceId, request.workspaceId)))
    if (!membership) throw notFound('Workspace')

    const code = randomBytes(32).toString('base64url')
    await db.insert(oauthCodes).values({
      codeHash: hashToken(code),
      clientId: client.id,
      userId: user.id,
      workspaceId: request.workspaceId,
      redirectUri: request.redirectUri,
      codeChallenge: request.codeChallenge,
      mayStartRuns: request.mayStartRuns,
      expiresAt: new Date(Date.now() + CODE_SECONDS * 1000),
    })
    // Codes nobody collected. Cheap to do here, and keeps the table from growing.
    await db.delete(oauthCodes).where(lt(oauthCodes.expiresAt, new Date()))

    const redirectTo = new URL(request.redirectUri)
    redirectTo.searchParams.set('code', code)
    if (request.state !== undefined) redirectTo.searchParams.set('state', request.state)
    redirectTo.searchParams.set('iss', publicOrigin(c))
    return c.json({ redirectTo: redirectTo.href })
  })

  /** Apps the user has connected, in any of their workspaces. */
  .get('/grants', async (c) => {
    const rows = await db
      .select({
        id: oauthGrants.id,
        app: oauthClients.name,
        workspace: workspaces.name,
        mayStartRuns: oauthGrants.mayStartRuns,
        createdAt: oauthGrants.createdAt,
        lastUsedAt: oauthGrants.lastUsedAt,
      })
      .from(oauthGrants)
      .innerJoin(oauthClients, eq(oauthClients.id, oauthGrants.clientId))
      .innerJoin(workspaces, eq(workspaces.id, oauthGrants.workspaceId))
      .where(and(eq(oauthGrants.userId, c.var.auth.user.id), gt(oauthGrants.refreshExpiresAt, new Date())))
      .orderBy(desc(oauthGrants.createdAt))
    return c.json(rows)
  })

  /** Allows an app to start runs of agents, or no longer. Holds from its next request on. */
  .patch('/grants/:id', jsonBody(grantBody), async (c) => {
    const id = c.req.param('id')
    if (!z.uuid().safeParse(id).success) throw notFound('Connected app')
    const { mayStartRuns } = c.req.valid('json')
    const changed = await db
      .update(oauthGrants)
      .set({ mayStartRuns })
      .where(and(eq(oauthGrants.id, id), eq(oauthGrants.userId, c.var.auth.user.id)))
      .returning({ id: oauthGrants.id, mayStartRuns: oauthGrants.mayStartRuns })
    if (changed.length === 0) throw notFound('Connected app')
    return c.json(changed[0])
  })

  /** Disconnects an app: its tokens stop working at once. */
  .delete('/grants/:id', async (c) => {
    const id = c.req.param('id')
    if (!z.uuid().safeParse(id).success) throw notFound('Connected app')
    const removed = await db
      .delete(oauthGrants)
      .where(and(eq(oauthGrants.id, id), eq(oauthGrants.userId, c.var.auth.user.id)))
      .returning({ id: oauthGrants.id })
    if (removed.length === 0) throw notFound('Connected app')
    return c.body(null, 204)
  })
