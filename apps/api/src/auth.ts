import { createHash, randomBytes, scrypt, timingSafeEqual } from 'node:crypto'
import { promisify } from 'node:util'
import { and, eq, gt, inArray, ne, sql } from 'drizzle-orm'
import { getConnInfo } from '@hono/node-server/conninfo'
import type { Context, MiddlewareHandler } from 'hono'
import { deleteCookie, getCookie, setCookie } from 'hono/cookie'
import { seesTeam } from './access.ts'
import type { Transaction } from './connections/lock.ts'
import { type Database, db } from './db/client.ts'
import { apiTokens, oauthGrants, sessions, teamMembers, teams, users, workspaceInviteTeams, workspaceInvites, workspaceMembers, workspaces } from './db/schema.ts'
import { ApiError } from './http.ts'

const scryptAsync = promisify(scrypt)

const SESSION_COOKIE = 'sprout_session'
const SESSION_DAYS = 30
const KEY_LENGTH = 64

/** Who is making the request. Set by `requireAuth` for every route behind it. */
export interface Auth {
  /** The browser session, or null when the request carries an API token instead. */
  sessionId: string | null
  /** The connected app that makes the request, if it is one. Null for a browser session and for an API token. */
  app: { grantId: string; mayStartRuns: boolean } | null
  /** Only `asRunStarter` sets this, on a copy: the app is starting or looking at a run of an agent. See `requirePerson`. */
  isStartingRun?: true
  user: { id: string; name: string; email: string }
  workspace: { id: string; name: string; slug: string }
  /** The user's role in `workspace`. */
  role: 'owner' | 'member' | 'guest'
  /** Whether the user administers the whole Sprout instance. */
  isAdmin: boolean
  /** False for accounts that only sign in through a single sign-on provider. */
  hasPassword: boolean
}

export type AppEnv = { Variables: { auth: Auth } }

/** Hashes a password with scrypt and a random salt. Stored as `salt:hash`, both hex. */
export async function hashPassword(password: string) {
  const salt = randomBytes(16)
  const hash = (await scryptAsync(password, salt, KEY_LENGTH)) as Buffer
  return `${salt.toString('hex')}:${hash.toString('hex')}`
}

export async function verifyPassword(password: string, stored: string) {
  const [saltHex, hashHex] = stored.split(':')
  if (!saltHex || !hashHex) return false
  const expected = Buffer.from(hashHex, 'hex')
  const actual = (await scryptAsync(password, Buffer.from(saltHex, 'hex'), expected.length)) as Buffer
  return actual.length === expected.length && timingSafeEqual(actual, expected)
}

// Verifying against this when the email is unknown keeps the response time the
// same as for a wrong password, so sign-in does not reveal which emails exist.
const DUMMY_HASH = await hashPassword(randomBytes(16).toString('hex'))

export async function verifyPasswordOrDummy(password: string, stored: string | undefined) {
  const matches = await verifyPassword(password, stored ?? DUMMY_HASH)
  return stored !== undefined && matches
}

/** Tokens (session cookies, invite links) are only ever stored as this hash. */
export const hashToken = (token: string) => createHash('sha256').update(token).digest('hex')

/**
 * Where a request came from, for showing people their own sessions. Taken from the proxy's
 * X-Forwarded-For header when there is one, which a client can forge if it reaches the API
 * directly, so treat it as information and never as proof.
 */
export function clientAddress(c: Context) {
  let address = c.req.header('x-forwarded-for')?.split(',')[0].trim()
  if (!address) {
    try {
      address = getConnInfo(c).remote.address
    } catch {
      // No socket, e.g. a request made in-process by a test.
    }
  }
  // "::ffff:203.0.113.7" is how an IPv4 address looks on an IPv6 socket; show the plain form.
  return address?.replace(/^::ffff:/i, '').slice(0, 64) || null
}

/** Starts a session and sets its cookie. Only a hash of the cookie value is stored. */
export async function createSession(c: Context, database: Database, userId: string, workspaceId: string) {
  const token = randomBytes(32).toString('base64url')
  const expiresAt = new Date(Date.now() + SESSION_DAYS * 24 * 60 * 60 * 1000)
  await database.insert(sessions).values({
    tokenHash: hashToken(token),
    userId,
    workspaceId,
    expiresAt,
    userAgent: c.req.header('user-agent')?.slice(0, 500) ?? null,
    ipAddress: clientAddress(c),
    lastActiveAt: new Date(),
  })
  setCookie(c, SESSION_COOKIE, token, {
    httpOnly: true,
    sameSite: 'Lax',
    secure: process.env.NODE_ENV === 'production',
    path: '/',
    expires: expiresAt,
  })
}

export async function endSession(c: Context) {
  const token = getCookie(c, SESSION_COOKIE)
  if (token) await db.delete(sessions).where(eq(sessions.tokenHash, hashToken(token)))
  deleteCookie(c, SESSION_COOKIE, { path: '/' })
}

/** API tokens start with this, so they are easy to recognise in configs and secret scanners. */
export const API_TOKEN_PREFIX = 'sprout_'

const authColumns = {
  user: { id: users.id, name: users.name, email: users.email },
  workspace: { id: workspaces.id, name: workspaces.name, slug: workspaces.slug },
  role: workspaceMembers.role,
  isAdmin: users.isAdmin,
  hasPassword: sql<boolean>`${users.passwordHash} is not null`,
}

/** The API token from an `Authorization: Bearer` header, if the request has one. */
export function bearerToken(c: Context) {
  const match = /^Bearer\s+(\S+)$/i.exec(c.req.header('authorization') ?? '')
  return match ? match[1] : null
}

/** Access tokens issued through OAuth start with this; see `routes/oauth.ts`. */
export const OAUTH_ACCESS_PREFIX = 'sprout_oat_'

async function readTokenAuth(token: string): Promise<Auth | null> {
  if (token.startsWith(OAUTH_ACCESS_PREFIX)) return readOAuthAuth(token)
  if (!token.startsWith(API_TOKEN_PREFIX)) return null
  const [row] = await db
    .select({ tokenId: apiTokens.id, lastUsedAt: apiTokens.lastUsedAt, ...authColumns })
    .from(apiTokens)
    .innerJoin(users, eq(users.id, apiTokens.userId))
    .innerJoin(workspaces, eq(workspaces.id, apiTokens.workspaceId))
    // As for sessions: a token stops working the moment its owner is removed from the workspace.
    .innerJoin(
      workspaceMembers,
      and(
        eq(workspaceMembers.workspaceId, apiTokens.workspaceId),
        eq(workspaceMembers.userId, apiTokens.userId),
      ),
    )
    .where(eq(apiTokens.tokenHash, hashToken(token)))
  if (!row) return null

  if (isStale(row.lastUsedAt)) {
    await db.update(apiTokens).set({ lastUsedAt: new Date() }).where(eq(apiTokens.id, row.tokenId))
  }
  const { tokenId: _tokenId, lastUsedAt: _lastUsedAt, ...auth } = row
  return { sessionId: null, app: null, ...auth }
}

async function readOAuthAuth(token: string): Promise<Auth | null> {
  const [row] = await db
    .select({ grantId: oauthGrants.id, mayStartRuns: oauthGrants.mayStartRuns, lastUsedAt: oauthGrants.lastUsedAt, ...authColumns })
    .from(oauthGrants)
    .innerJoin(users, eq(users.id, oauthGrants.userId))
    .innerJoin(workspaces, eq(workspaces.id, oauthGrants.workspaceId))
    .innerJoin(
      workspaceMembers,
      and(
        eq(workspaceMembers.workspaceId, oauthGrants.workspaceId),
        eq(workspaceMembers.userId, oauthGrants.userId),
      ),
    )
    .where(and(eq(oauthGrants.accessTokenHash, hashToken(token)), gt(oauthGrants.accessExpiresAt, new Date())))
  if (!row) return null

  if (isStale(row.lastUsedAt)) {
    await db.update(oauthGrants).set({ lastUsedAt: new Date() }).where(eq(oauthGrants.id, row.grantId))
  }
  const { grantId, mayStartRuns, lastUsedAt: _lastUsedAt, ...auth } = row
  return { sessionId: null, app: { grantId, mayStartRuns }, ...auth }
}

/** "Last used" only needs to be roughly right, so it is written at most once a minute. */
const isStale = (lastUsedAt: Date | null) => !lastUsedAt || lastUsedAt.getTime() < Date.now() - 60_000

/**
 * Works out who is making the request: from an API token if it sends one, otherwise from
 * its session cookie. Returns null when there is neither, or it is unknown or expired.
 */
export async function readAuth(c: Context): Promise<Auth | null> {
  const bearer = bearerToken(c)
  if (bearer) return readTokenAuth(bearer)

  const token = getCookie(c, SESSION_COOKIE)
  if (!token) return null
  const [row] = await db
    .select({
      sessionId: sessions.id,
      lastActiveAt: sessions.lastActiveAt,
      userAgent: sessions.userAgent,
      ...authColumns,
    })
    .from(sessions)
    .innerJoin(users, eq(users.id, sessions.userId))
    .innerJoin(workspaces, eq(workspaces.id, sessions.workspaceId))
    // Joining on membership ends the session's access the moment someone is removed from the workspace.
    .innerJoin(
      workspaceMembers,
      and(
        eq(workspaceMembers.workspaceId, sessions.workspaceId),
        eq(workspaceMembers.userId, sessions.userId),
      ),
    )
    .where(and(eq(sessions.tokenHash, hashToken(token)), gt(sessions.expiresAt, new Date())))
  if (!row) return null

  if (isStale(row.lastActiveAt) || row.userAgent === null) {
    await db
      .update(sessions)
      .set({
        lastActiveAt: new Date(),
        ipAddress: clientAddress(c),
        // Fills in the device for sessions that began before it was recorded.
        userAgent: sql`coalesce(${sessions.userAgent}, ${c.req.header('user-agent')?.slice(0, 500) ?? null})`,
      })
      .where(eq(sessions.id, row.sessionId))
  }
  const { lastActiveAt: _lastActiveAt, userAgent: _userAgent, ...auth } = row
  return { app: null, ...auth }
}

/** Rejects requests without a valid session and exposes the session as `c.var.auth`. */
export const requireAuth: MiddlewareHandler<AppEnv> = async (c, next) => {
  const auth = await readAuth(c)
  if (!auth) throw new ApiError(401, 'unauthenticated', 'Sign in to continue.')
  c.set('auth', auth)
  await next()
}

/**
 * Returns the browser session's id, rejecting requests made with an API token. For actions
 * that only make sense in the browser, such as switching workspace, and for managing tokens
 * themselves, so that a leaked token cannot be used to mint more.
 */
export function requireSession(auth: Auth) {
  if (auth.sessionId === null) {
    throw new ApiError(403, 'forbidden', 'This cannot be done with an API token. Sign in instead.')
  }
  return auth.sessionId
}

/**
 * What a connected app acts with when it starts a run of an agent, or looks at one, for its user. Refused unless
 * the user has allowed the app that, and always for guests: this does not pass the routes that have `refuseGuests`.
 * The rest of the API never gets this, so a token opens nothing else with it.
 */
export function asRunStarter(auth: Auth): Auth {
  checkNotGuest(auth)
  if (!auth.app?.mayStartRuns) {
    throw new ApiError(
      403,
      'runs_not_allowed',
      auth.app
        ? 'This app is not allowed to start agents. The user can allow it in Sprout, under Account settings → Security & access → Connected apps.'
        : 'An API token cannot start agents. Connect the app by signing in to Sprout in the browser, and allow it to start agents there.',
    )
  }
  return { ...auth, isStartingRun: true }
}

/** Like `requireSession`, for what a run of an agent needs: also lets through what `asRunStarter` has. */
export function requirePerson(auth: Auth) {
  if (!auth.isStartingRun) requireSession(auth)
}

/**
 * For right before a run is saved, because asking the code host took a while: whether the app may still start one, and
 * its user is still in the workspace, and no guest. Nothing to check for a browser session.
 */
export async function checkStillAllowed(database: Pick<Database, 'select'>, { app, user, workspace }: Auth) {
  if (!app) return
  const [allowed] = await database
    .select({ id: oauthGrants.id })
    .from(oauthGrants)
    .innerJoin(workspaceMembers, and(eq(workspaceMembers.workspaceId, oauthGrants.workspaceId), eq(workspaceMembers.userId, oauthGrants.userId), ne(workspaceMembers.role, 'guest')))
    .where(and(eq(oauthGrants.id, app.grantId), eq(oauthGrants.userId, user.id), eq(oauthGrants.workspaceId, workspace.id), eq(oauthGrants.mayStartRuns, true)))
  if (!allowed) throw new ApiError(403, 'runs_not_allowed', 'This app is no longer allowed to start agents. Nothing was started.')
}

/** Rejects the request unless it comes from an administrator's browser session. Use after `requireAuth`. */
export const requireAdmin: MiddlewareHandler<AppEnv> = async (c, next) => {
  requireSession(c.var.auth)
  if (!c.var.auth.isAdmin) {
    throw new ApiError(403, 'forbidden', 'Only administrators can do this.')
  }
  await next()
}

/** Rejects the request unless the signed-in user owns the workspace. Use after `requireAuth`. */
export const requireOwner: MiddlewareHandler<AppEnv> = async (c, next) => {
  if (c.var.auth.role !== 'owner') {
    throw new ApiError(403, 'forbidden', 'Only workspace owners can do this.')
  }
  await next()
}

function checkNotGuest({ role }: Auth) {
  if (role === 'guest') throw new ApiError(403, 'forbidden', 'Guests of a workspace cannot do this.')
}

/** Rejects guests, who only work with the issues of their teams. Use after `requireAuth`. */
export const refuseGuests: MiddlewareHandler<AppEnv> = async (c, next) => {
  checkNotGuest(c.var.auth)
  await next()
}

/** Finds a usable invite by the token from its link. Returns null if unknown, revoked or expired. */
export async function findInvite(database: Database, token: string) {
  const [invite] = await database
    .select({
      id: workspaceInvites.id,
      role: workspaceInvites.role,
      createdById: workspaceInvites.createdById,
      workspace: { id: workspaces.id, name: workspaces.name, slug: workspaces.slug },
    })
    .from(workspaceInvites)
    .innerJoin(workspaces, eq(workspaces.id, workspaceInvites.workspaceId))
    .where(and(eq(workspaceInvites.tokenHash, hashToken(token)), gt(workspaceInvites.expiresAt, new Date())))
  return invite ?? null
}

/**
 * Makes someone a member of an invite's workspace, or a guest with the invite's teams. Nothing changes for someone
 * who is in it already. Returns the role they have there.
 */
export async function joinThrough(tx: Transaction, invite: NonNullable<Awaited<ReturnType<typeof findInvite>>>, userId: string): Promise<Auth['role']> {
  const workspaceId = invite.workspace.id
  const [joined] = await tx.insert(workspaceMembers).values({ workspaceId, userId, role: invite.role }).onConflictDoNothing().returning({ role: workspaceMembers.role })
  if (!joined) {
    const [member] = await tx
      .select({ role: workspaceMembers.role })
      .from(workspaceMembers)
      .where(and(eq(workspaceMembers.workspaceId, workspaceId), eq(workspaceMembers.userId, userId)))
    return member.role
  }
  if (joined.role === 'guest' && invite.createdById) {
    // Nobody can make these private, or take whoever wrote the invite out of them, until this is done. See `lockTeam`.
    await tx
      .select({ id: teams.id })
      .from(teams)
      .where(inArray(teams.id, tx.select({ id: workspaceInviteTeams.teamId }).from(workspaceInviteTeams).where(eq(workspaceInviteTeams.inviteId, invite.id))))
      .orderBy(teams.id)
      .for('no key update')
    const given = await tx
      .select({ teamId: workspaceInviteTeams.teamId })
      .from(workspaceInviteTeams)
      // Whoever wrote the invite can have lost a team since.
      .where(and(eq(workspaceInviteTeams.inviteId, invite.id), seesTeam({ userId: invite.createdById, workspaceId }, workspaceInviteTeams.teamId)))
    if (given.length > 0) await tx.insert(teamMembers).values(given.map(({ teamId }) => ({ teamId, userId }))).onConflictDoNothing()
  }
  return joined.role
}
