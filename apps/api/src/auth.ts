import { createHash, randomBytes, scrypt, timingSafeEqual } from 'node:crypto'
import { promisify } from 'node:util'
import { and, eq, gt } from 'drizzle-orm'
import type { Context, MiddlewareHandler } from 'hono'
import { deleteCookie, getCookie, setCookie } from 'hono/cookie'
import { type Database, db } from './db/client.ts'
import { sessions, users, workspaceInvites, workspaceMembers, workspaces } from './db/schema.ts'
import { ApiError } from './http.ts'

const scryptAsync = promisify(scrypt)

const SESSION_COOKIE = 'sprout_session'
const SESSION_DAYS = 30
const KEY_LENGTH = 64

/** Who is making the request. Set by `requireAuth` for every route behind it. */
export interface Auth {
  sessionId: string
  user: { id: string; name: string; email: string }
  workspace: { id: string; name: string; slug: string }
  /** The user's role in `workspace`. */
  role: 'owner' | 'member'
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

/** Starts a session and sets its cookie. Only a hash of the cookie value is stored. */
export async function createSession(c: Context, database: Database, userId: string, workspaceId: string) {
  const token = randomBytes(32).toString('base64url')
  const expiresAt = new Date(Date.now() + SESSION_DAYS * 24 * 60 * 60 * 1000)
  await database.insert(sessions).values({ tokenHash: hashToken(token), userId, workspaceId, expiresAt })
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

/** Looks up the request's session. Returns null when there is none or it has expired. */
export async function readAuth(c: Context): Promise<Auth | null> {
  const token = getCookie(c, SESSION_COOKIE)
  if (!token) return null
  const [row] = await db
    .select({
      sessionId: sessions.id,
      user: { id: users.id, name: users.name, email: users.email },
      workspace: { id: workspaces.id, name: workspaces.name, slug: workspaces.slug },
      role: workspaceMembers.role,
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
  return row ?? null
}

/** Rejects requests without a valid session and exposes the session as `c.var.auth`. */
export const requireAuth: MiddlewareHandler<AppEnv> = async (c, next) => {
  const auth = await readAuth(c)
  if (!auth) throw new ApiError(401, 'unauthenticated', 'Sign in to continue.')
  c.set('auth', auth)
  await next()
}

/** Rejects the request unless the signed-in user owns the workspace. Use after `requireAuth`. */
export const requireOwner: MiddlewareHandler<AppEnv> = async (c, next) => {
  if (c.var.auth.role !== 'owner') {
    throw new ApiError(403, 'forbidden', 'Only workspace owners can do this.')
  }
  await next()
}

/** Finds a usable invite by the token from its link. Returns null if unknown, revoked or expired. */
export async function findInvite(database: Database, token: string) {
  const [invite] = await database
    .select({
      id: workspaceInvites.id,
      workspace: { id: workspaces.id, name: workspaces.name, slug: workspaces.slug },
    })
    .from(workspaceInvites)
    .innerJoin(workspaces, eq(workspaces.id, workspaceInvites.workspaceId))
    .where(and(eq(workspaceInvites.tokenHash, hashToken(token)), gt(workspaceInvites.expiresAt, new Date())))
  return invite ?? null
}
