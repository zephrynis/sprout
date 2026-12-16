import { and, eq, ne } from 'drizzle-orm'
import { Hono } from 'hono'
import { z } from 'zod'
import { type AppEnv, hashPassword, requireSession, verifyPassword } from '../auth.ts'
import { db } from '../db/client.ts'
import { sessions, users } from '../db/schema.ts'
import { ApiError, jsonBody } from '../http.ts'
import { email, isUniqueViolation, sessionBody } from './auth.ts'

const profileBody = z
  .object({
    name: z.string().trim().min(1).max(100),
    email,
    /** Needed to change the email, since the email is what you sign in with. */
    currentPassword: z.string().min(1).max(200),
  })
  .partial()

const passwordBody = z.object({
  /** Not needed by accounts that have no password yet, having only used single sign-on. */
  currentPassword: z.string().max(200).optional(),
  newPassword: z.string().min(8).max(200),
})

async function requirePassword(userId: string, password: string | undefined) {
  const [user] = await db.select({ passwordHash: users.passwordHash }).from(users).where(eq(users.id, userId))
  if (!password || !user?.passwordHash || !(await verifyPassword(password, user.passwordHash))) {
    throw new ApiError(400, 'wrong_password', 'Your current password is incorrect.')
  }
}

/** The signed-in user's own account. These routes need a browser session, not an API token. */
export const accountRoutes = new Hono<AppEnv>()
  .use(async (c, next) => {
    requireSession(c.var.auth)
    await next()
  })

  /** Changes the name, the email, or both. Answers with the updated session. */
  .patch('/', jsonBody(profileBody), async (c) => {
    const auth = c.var.auth
    const input = c.req.valid('json')
    const changes: { name?: string; email?: string } = {}
    if (input.name !== undefined && input.name !== auth.user.name) changes.name = input.name
    if (input.email !== undefined && input.email !== auth.user.email) {
      if (!auth.hasPassword) {
        throw new ApiError(400, 'no_password', 'Set a password before changing your email.')
      }
      await requirePassword(auth.user.id, input.currentPassword)
      changes.email = input.email
    }
    if (Object.keys(changes).length === 0) return c.json(sessionBody(auth))

    try {
      const [user] = await db
        .update(users)
        .set(changes)
        .where(eq(users.id, auth.user.id))
        .returning({ id: users.id, name: users.name, email: users.email })
      return c.json(sessionBody({ ...auth, user }))
    } catch (error) {
      if (isUniqueViolation(error)) {
        throw new ApiError(409, 'email_taken', 'An account with this email already exists.')
      }
      throw error
    }
  })

  /** Changes the password and signs the account out everywhere except here. */
  .post('/password', jsonBody(passwordBody), async (c) => {
    const { user } = c.var.auth
    const sessionId = requireSession(c.var.auth)
    const input = c.req.valid('json')
    if (c.var.auth.hasPassword) await requirePassword(user.id, input.currentPassword)
    const passwordHash = await hashPassword(input.newPassword)
    await db.transaction(async (tx) => {
      await tx.update(users).set({ passwordHash }).where(eq(users.id, user.id))
      await tx.delete(sessions).where(and(eq(sessions.userId, user.id), ne(sessions.id, sessionId)))
    })
    return c.body(null, 204)
  })

  /** Ends every other session of this account, e.g. after using a shared computer. */
  .post('/sign-out-others', async (c) => {
    const sessionId = requireSession(c.var.auth)
    const ended = await db
      .delete(sessions)
      .where(and(eq(sessions.userId, c.var.auth.user.id), ne(sessions.id, sessionId)))
      .returning({ id: sessions.id })
    return c.json({ ended: ended.length })
  })
