/**
 * Signing in through an OpenID Connect provider that an administrator has set up.
 *
 *  1. `GET /api/auth/oidc/<slug>/start` sends the browser to the provider.
 *  2. The provider sends it back to `.../callback` with a code, which is swapped for an ID
 *     token saying who signed in.
 *  3. That identity is matched to a Sprout account (or one is created), a session starts,
 *     and the browser is sent into the app.
 *
 * These are page navigations, not API calls, so problems are reported by redirecting to
 * the sign-in page with an `error` code for it to explain.
 *
 * Someone already signed in can use the same round trip to link a provider to their account
 * (`POST /api/account/identities/link`). They return to their connected accounts instead.
 */
import { createHash, randomBytes } from 'node:crypto'
import { and, eq, lt } from 'drizzle-orm'
import type { Context } from 'hono'
import { Hono } from 'hono'
import { deleteCookie, getCookie, setCookie } from 'hono/cookie'
import { createRemoteJWKSet, jwtVerify } from 'jose'
import { z } from 'zod'
import { createSession, findInvite, hashToken, readAuth } from '../auth.ts'
import { readClientSecret } from '../client-secrets.ts'
import { type Database, db } from '../db/client.ts'
import { oidcLogins, oidcProviders, userIdentities, users, workspaceMembers } from '../db/schema.ts'
import { LIMITS, addressOf, countAttempt } from '../rate-limit.ts'
import { getSettings } from '../settings.ts'
import { createWorkspace, defaultWorkspaceName, firstMembership, generateUsername, isUniqueViolation, noAdminYet } from './auth.ts'
import { publicOrigin } from './oauth.ts'

const LOGIN_COOKIE = 'sprout_oidc'
const LOGIN_MINUTES = 10

/** Why a sign-in did not complete. The sign-in page turns each into a sentence. */
export type OidcErrorCode =
  | 'provider_unavailable'
  | 'provider_denied'
  | 'sign_in_expired'
  | 'sign_in_failed'
  | 'email_missing'
  | 'email_unverified'
  | 'no_account'
  | 'invite_required'
  | 'no_workspace'
  | 'too_many_attempts'
  | 'identity_taken'

class OidcError extends Error {
  readonly code: OidcErrorCode
  constructor(code: OidcErrorCode, detail?: string) {
    super(detail ?? code)
    this.code = code
  }
}

// ---------------------------------------------------------------------------
// Talking to the provider

const discoveryDocument = z.object({
  issuer: z.string(),
  authorization_endpoint: z.url(),
  token_endpoint: z.url(),
  jwks_uri: z.url(),
  userinfo_endpoint: z.url().optional(),
  token_endpoint_auth_methods_supported: z.array(z.string()).optional(),
})
type Discovery = z.infer<typeof discoveryDocument>

const discoveryCache = new Map<string, { document: Discovery; fetchedAt: number }>()
const keySets = new Map<string, ReturnType<typeof createRemoteJWKSet>>()

/** Issuers must use https, except on this computer or outside production (for local testing). */
export function issuerProblem(issuer: string) {
  const url = URL.parse(issuer)
  if (!url || (url.protocol !== 'https:' && url.protocol !== 'http:')) return 'Enter a full address, starting with https://.'
  const local = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)
  if (url.protocol === 'http:' && !local && process.env.NODE_ENV === 'production') {
    return 'The issuer must use https.'
  }
  return null
}

/** Fetches the provider's settings from its issuer address, as OpenID Connect Discovery defines. */
export async function discover(issuer: string, { fresh = false } = {}): Promise<Discovery> {
  const cached = discoveryCache.get(issuer)
  if (!fresh && cached && Date.now() - cached.fetchedAt < 10 * 60_000) return cached.document

  const problem = issuerProblem(issuer)
  if (problem) throw new OidcError('provider_unavailable', problem)
  let body: unknown
  try {
    const response = await fetch(`${issuer.replace(/\/+$/, '')}/.well-known/openid-configuration`, {
      headers: { Accept: 'application/json' },
      signal: AbortSignal.timeout(10_000),
    })
    if (!response.ok) throw new Error(`it answered ${response.status}`)
    body = await response.json()
  } catch (error) {
    throw new OidcError(
      'provider_unavailable',
      `Could not read the provider's settings from that issuer: ${error instanceof Error ? error.message : 'unknown error'}.`,
    )
  }
  const parsed = discoveryDocument.safeParse(body)
  if (!parsed.success) {
    throw new OidcError('provider_unavailable', 'That address did not return OpenID Connect settings.')
  }
  // The spec requires an exact match, which stops one issuer passing itself off as another.
  if (parsed.data.issuer.replace(/\/+$/, '') !== issuer.replace(/\/+$/, '')) {
    throw new OidcError(
      'provider_unavailable',
      `The provider says its issuer is ${parsed.data.issuer}. Enter that exact address.`,
    )
  }
  discoveryCache.set(issuer, { document: parsed.data, fetchedAt: Date.now() })
  return parsed.data
}

function keySetFor(jwksUri: string) {
  let keys = keySets.get(jwksUri)
  if (!keys) {
    keys = createRemoteJWKSet(new URL(jwksUri))
    keySets.set(jwksUri, keys)
  }
  return keys
}

export const callbackUrl = (c: Context, slug: string) => `${publicOrigin(c)}/api/auth/oidc/${slug}/callback`

type Provider = typeof oidcProviders.$inferSelect

interface Identity {
  subject: string
  email: string | null
  emailVerified: boolean
  name: string | null
}

/** Swaps the code for tokens and checks the ID token really came from the provider, for us, for this attempt. */
async function redeemCode(
  c: Context,
  provider: Provider,
  login: { codeVerifier: string; nonce: string },
  code: string,
): Promise<Identity> {
  const discovery = await discover(provider.issuer)
  const form = new URLSearchParams({
    grant_type: 'authorization_code',
    code,
    redirect_uri: callbackUrl(c, provider.slug),
    code_verifier: login.codeVerifier,
  })
  const headers: Record<string, string> = {
    'Content-Type': 'application/x-www-form-urlencoded',
    Accept: 'application/json',
  }
  // Providers accept the client secret in a header by default; a few only take it in the form.
  const clientSecret = readClientSecret(provider)
  const methods = discovery.token_endpoint_auth_methods_supported
  if (methods && !methods.includes('client_secret_basic') && methods.includes('client_secret_post')) {
    form.set('client_id', provider.clientId)
    form.set('client_secret', clientSecret)
  } else {
    const credentials = `${encodeURIComponent(provider.clientId)}:${encodeURIComponent(clientSecret)}`
    headers.Authorization = `Basic ${Buffer.from(credentials).toString('base64')}`
  }

  const response = await fetch(discovery.token_endpoint, {
    method: 'POST',
    headers,
    body: form,
    signal: AbortSignal.timeout(10_000),
  })
  const tokens = (await response.json().catch(() => null)) as { id_token?: unknown; access_token?: unknown } | null
  if (!response.ok || typeof tokens?.id_token !== 'string') {
    throw new OidcError('sign_in_failed', `The provider refused the code (${response.status}).`)
  }

  const { payload } = await jwtVerify(tokens.id_token, keySetFor(discovery.jwks_uri), {
    issuer: discovery.issuer,
    audience: provider.clientId,
  })
  if (!payload.sub || payload.nonce !== login.nonce) {
    throw new OidcError('sign_in_failed', 'The ID token does not belong to this sign-in.')
  }

  let claims: Record<string, unknown> = payload
  // Some providers leave the email out of the ID token and only give it on request.
  if (typeof claims.email !== 'string' && discovery.userinfo_endpoint && typeof tokens.access_token === 'string') {
    const userinfo = await fetch(discovery.userinfo_endpoint, {
      headers: { Authorization: `Bearer ${tokens.access_token}`, Accept: 'application/json' },
      signal: AbortSignal.timeout(10_000),
    })
    const more = (await userinfo.json().catch(() => null)) as Record<string, unknown> | null
    // The spec says to ignore a userinfo answer about a different person.
    if (userinfo.ok && more?.sub === payload.sub) claims = { ...more, ...payload, email: more.email, email_verified: more.email_verified }
  }

  const text = (value: unknown) => (typeof value === 'string' && value.trim() ? value.trim() : null)
  return {
    subject: payload.sub,
    email: text(claims.email)?.toLowerCase() ?? null,
    emailVerified: claims.email_verified === true || claims.email_verified === 'true',
    name: text(claims.name) ?? text(claims.preferred_username),
  }
}

// ---------------------------------------------------------------------------
// Matching the identity to an account

/** Links an identity to an account unless it is already linked. Returns the account it belongs to. */
async function addIdentity(database: Database, provider: Provider, identity: Identity, userId: string) {
  await database
    .insert(userIdentities)
    .values({ userId, providerId: provider.id, subject: identity.subject })
    .onConflictDoNothing()
  const [linked] = await database
    .select({ userId: userIdentities.userId })
    .from(userIdentities)
    .where(and(eq(userIdentities.providerId, provider.id), eq(userIdentities.subject, identity.subject)))
  return linked?.userId
}

/** Finds or creates the account for an identity and returns its id and the workspace to open. */
async function resolveAccount(provider: Provider, identity: Identity, inviteToken: string | null) {
  // Read before the transaction: inside, it would need a second connection while holding one,
  // and enough sign-ins at once would leave none for any of them.
  const { allowSignUp } = await getSettings()
  return db.transaction(async (tx) => {
    const invite = inviteToken ? await findInvite(tx, inviteToken) : null

    const [linked] = await tx
      .select({ userId: userIdentities.userId })
      .from(userIdentities)
      .where(and(eq(userIdentities.providerId, provider.id), eq(userIdentities.subject, identity.subject)))
    let userId = linked?.userId

    if (!userId) {
      if (!identity.email) throw new OidcError('email_missing')
      // Locked before adding the identity below, so two sign-ins cannot each add something the
      // other waits for. Not the stronger 'update': adding a row that refers to this account, as
      // linking does, would wait for that while holding the identity this needs.
      const [existing] = await tx
        .select({ id: users.id })
        .from(users)
        .where(eq(users.email, identity.email))
        .for('no key update')
      if (existing) {
        // Only take the provider's word for who owns an address if it has checked. Otherwise
        // anyone could register someone else's email there and walk into their account.
        if (!identity.emailVerified) throw new OidcError('email_unverified')
        userId = existing.id
      } else {
        if (!provider.createAccounts) throw new OidcError('no_account')
        if (!invite && !allowSignUp) throw new OidcError('invite_required')
        const name = identity.name ?? identity.email.split('@')[0]
        const [created] = await tx
          .insert(users)
          .values({ name: name.slice(0, 100), username: await generateUsername(tx, name), email: identity.email, isAdmin: await noAdminYet(tx) })
          .returning({ id: users.id })
        userId = created.id
        if (!invite) await createWorkspace(tx, userId, defaultWorkspaceName(name))
      }
      // Someone may have linked the identity since it was looked up. That is fine if it was to this account.
      const owner = await addIdentity(tx, provider, identity, userId)
      if (owner !== userId) throw new OidcError('sign_in_failed', 'The identity was just linked to another account.')
    }

    // Following an invite link through single sign-on joins that workspace, new account or not.
    if (invite) {
      await tx.insert(workspaceMembers).values({ workspaceId: invite.workspace.id, userId }).onConflictDoNothing()
      return { userId, workspaceId: invite.workspace.id }
    }
    // One at a time for each account, as for passwords, so signing in twice at once does not
    // create two workspaces.
    const [user] = await tx.select({ name: users.name }).from(users).where(eq(users.id, userId)).for('no key update')
    const membership = await firstMembership(tx, userId)
    if (membership) return { userId, workspaceId: membership.workspace.id }

    // Removed from their only workspace: they get a new one on the same terms as a new account.
    if (!allowSignUp) throw new OidcError('no_workspace')
    const workspace = await createWorkspace(tx, userId, defaultWorkspaceName(user.name))
    return { userId, workspaceId: workspace.id }
  })
}

/** Links an identity to the account of someone already signed in, who has just proved it is theirs. */
async function linkIdentity(provider: Provider, identity: Identity, userId: string) {
  if ((await addIdentity(db, provider, identity, userId)) !== userId) throw new OidcError('identity_taken')
}

// ---------------------------------------------------------------------------
// Routes

/** Only return to addresses inside the app. */
const safePath = (target: string | undefined | null) =>
  target && target.startsWith('/') && !target.startsWith('//') && !target.startsWith('/\\') ? target : null

/** Where people manage their linked sign-ins, and return to after linking one. */
const LINKED_PAGE = '/account/connected-accounts'

function fail(c: Context, code: OidcErrorCode, page = '/sign-in') {
  return c.redirect(`${page}?error=${code}`, 302)
}

export async function enabledProvider(slug: string) {
  const [provider] = await db
    .select()
    .from(oidcProviders)
    .where(and(eq(oidcProviders.slug, slug), eq(oidcProviders.enabled, true)))
  return provider
}

const cookieOptions = (c: Context, slug: string) => ({
  httpOnly: true,
  // Lax, so the cookie comes back when the provider redirects the browser to the callback.
  sameSite: 'Lax' as const,
  secure: process.env.NODE_ENV === 'production',
  path: new URL(callbackUrl(c, slug)).pathname,
})

/**
 * Records an attempt to sign in (or to link an identity) and returns the provider's address
 * to send this browser to. Throws `OidcError` if the provider cannot be reached.
 */
export async function beginLogin(
  c: Context,
  provider: Provider,
  attempt: Pick<typeof oidcLogins.$inferInsert, 'redirectTo' | 'inviteToken' | 'linkUserId'>,
) {
  const discovery = await discover(provider.issuer)
  const state = randomBytes(32).toString('base64url')
  const nonce = randomBytes(16).toString('base64url')
  const codeVerifier = randomBytes(32).toString('base64url')
  await db.delete(oidcLogins).where(lt(oidcLogins.expiresAt, new Date()))
  await db.insert(oidcLogins).values({
    ...attempt,
    stateHash: hashToken(state),
    providerId: provider.id,
    codeVerifier,
    nonce,
    expiresAt: new Date(Date.now() + LOGIN_MINUTES * 60_000),
  })
  // Ties the attempt to this browser, so a link made by someone else cannot finish a sign-in here.
  setCookie(c, LOGIN_COOKIE, state, { ...cookieOptions(c, provider.slug), maxAge: LOGIN_MINUTES * 60 })

  const url = new URL(discovery.authorization_endpoint)
  url.searchParams.set('response_type', 'code')
  url.searchParams.set('client_id', provider.clientId)
  url.searchParams.set('redirect_uri', callbackUrl(c, provider.slug))
  url.searchParams.set('scope', provider.scopes)
  url.searchParams.set('state', state)
  url.searchParams.set('nonce', nonce)
  url.searchParams.set('code_challenge', createHash('sha256').update(codeVerifier).digest('base64url'))
  url.searchParams.set('code_challenge_method', 'S256')
  return url.href
}

export const oidcRoutes = new Hono()
  .get('/:slug/start', async (c) => {
    // Each start stores a row and calls the provider, so it is not free to repeat.
    try {
      countAttempt(c, LIMITS.ssoStartPerAddress, addressOf(c))
    } catch {
      return fail(c, 'too_many_attempts')
    }
    const provider = await enabledProvider(c.req.param('slug'))
    if (!provider) return fail(c, 'provider_unavailable')

    try {
      const address = await beginLogin(c, provider, {
        redirectTo: safePath(c.req.query('redirect')),
        inviteToken: c.req.query('invite')?.slice(0, 200) ?? null,
      })
      return c.redirect(address, 302)
    } catch (error) {
      if (!(error instanceof OidcError)) throw error
      console.error(`OIDC provider "${provider.slug}":`, error.message)
      return fail(c, 'provider_unavailable')
    }
  })

  .get('/:slug/callback', async (c) => {
    const slug = c.req.param('slug')
    const state = c.req.query('state') ?? ''
    const cookie = getCookie(c, LOGIN_COOKIE)
    deleteCookie(c, LOGIN_COOKIE, cookieOptions(c, slug))

    // Deleting as we look it up makes each attempt single-use.
    const [login] = state
      ? await db.delete(oidcLogins).where(eq(oidcLogins.stateHash, hashToken(state))).returning()
      : []
    const provider = await enabledProvider(slug)
    if (!login || !provider || login.providerId !== provider.id || cookie !== state || login.expiresAt < new Date()) {
      return fail(c, 'sign_in_expired')
    }
    const page = login.linkUserId ? LINKED_PAGE : undefined
    if (login.linkUserId) {
      // The person may have signed out, or in as someone else, while they were at the provider.
      const auth = await readAuth(c)
      if (!auth?.sessionId || auth.user.id !== login.linkUserId) return fail(c, 'sign_in_expired', page)
    }
    // The person cancelled at the provider, or it turned them away.
    if (c.req.query('error')) return fail(c, 'provider_denied', page)
    const code = c.req.query('code')
    if (!code) return fail(c, 'sign_in_failed', page)

    try {
      const identity = await redeemCode(c, provider, login, code)
      if (login.linkUserId) {
        await linkIdentity(provider, identity, login.linkUserId)
        return c.redirect(`${LINKED_PAGE}?linked=${encodeURIComponent(provider.slug)}`, 302)
      }
      const account = await resolveAccount(provider, identity, login.inviteToken)
      await createSession(c, db, account.userId, account.workspaceId)
      return c.redirect(login.inviteToken ? '/inbox' : (safePath(login.redirectTo) ?? '/inbox'), 302)
    } catch (error) {
      if (error instanceof OidcError) {
        if (error.message !== error.code) console.error(`OIDC provider "${slug}":`, error.message)
        return fail(c, error.code, page)
      }
      // Two sign-ins at once for the same new person; the second finds the account on retry.
      if (isUniqueViolation(error)) return fail(c, 'sign_in_failed', page)
      // Signature, issuer, audience or expiry problems from the token check, or the provider being unreachable.
      console.error(`OIDC provider "${slug}":`, error)
      return fail(c, 'sign_in_failed', page)
    }
  })
