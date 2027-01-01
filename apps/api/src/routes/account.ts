import { and, desc, eq, gt, ne, sql } from 'drizzle-orm'
import type { Context } from 'hono'
import { Hono } from 'hono'
import { bodyLimit } from 'hono/body-limit'
import { z } from 'zod'
import { type AppEnv, hashPassword, requireSession, verifyPassword } from '../auth.ts'
import { db } from '../db/client.ts'
import { MAX_AVATAR_BYTES, avatarUrl, readImageUpload } from '../avatar.ts'
import { notificationSettings, sessions, userAvatars, userPreferences, users } from '../db/schema.ts'
import { ApiError, jsonBody, notFound } from '../http.ts'
import { LIMITS, countAttempt } from '../rate-limit.ts'
import { themeBody } from '../theme.ts'
import { email, isUniqueViolation, sessionBody } from './auth.ts'

const profileBody = z
  .object({
    name: z.string().trim().min(1).max(100),
    /** 3 to 30 letters, digits, dots, dashes and underscores, starting with a letter or digit. */
    username: z
      .string()
      .trim()
      .toLowerCase()
      .regex(/^[a-z0-9][a-z0-9._-]{2,29}$/, 'Use 3 to 30 letters, digits, dots, dashes or underscores.'),
    /** Null or empty clears it. */
    jobTitle: z.string().trim().max(100).nullable(),
    email,
    /** Needed to change the email, since the email is what you sign in with. */
    currentPassword: z.string().min(1).max(200),
  })
  .partial()

// Base64 is a third bigger than the file, plus the "data:" prefix.
const avatarBody = z.object({ image: z.string().max(Math.ceil(MAX_AVATAR_BYTES * 1.4) + 100) })

/** The parts of an account its owner can edit, as the profile page shows them. */
async function loadProfile(userId: string) {
  const [user] = await db
    .select({
      name: users.name,
      email: users.email,
      username: users.username,
      jobTitle: users.jobTitle,
      avatarUpdatedAt: users.avatarUpdatedAt,
    })
    .from(users)
    .where(eq(users.id, userId))
  const { avatarUpdatedAt, ...profile } = user
  return { ...profile, avatarUrl: avatarUrl(userId, avatarUpdatedAt) }
}

const notificationBody = z
  .object({ pullRequestComments: z.boolean(), pullRequestChecks: z.boolean(), pullRequestActivity: z.boolean() })
  .partial()

async function loadNotificationSettings(userId: string) {
  const [row] = await db.select().from(notificationSettings).where(eq(notificationSettings.userId, userId))
  return {
    pullRequestComments: row?.pullRequestComments ?? true,
    pullRequestChecks: row?.pullRequestChecks ?? true,
    pullRequestActivity: row?.pullRequestActivity ?? true,
  }
}

const preferencesBody = z.object({ theme: themeBody, importedTheme: themeBody }).partial()
const MAX_PREFERENCES_BYTES = 1024 * 1024

const passwordBody = z.object({
  /** Not needed by accounts that have no password yet, having only used single sign-on. */
  currentPassword: z.string().max(200).optional(),
  newPassword: z.string().min(8).max(200),
})

async function requirePassword(c: Context, userId: string, password: string | undefined) {
  countAttempt(c, LIMITS.passwordCheckPerUser, userId)
  const [user] = await db.select({ passwordHash: users.passwordHash }).from(users).where(eq(users.id, userId))
  if (!password || !user?.passwordHash || !(await verifyPassword(password, user.passwordHash))) {
    throw new ApiError(400, 'wrong_password', 'Your current password is incorrect.')
  }
}

async function emailTaken(address: string, exceptUserId: string) {
  const [other] = await db
    .select({ id: users.id })
    .from(users)
    .where(and(eq(users.email, address), ne(users.id, exceptUserId)))
  return other !== undefined
}

/** The signed-in user's own account. These routes need a browser session, not an API token. */
export const accountRoutes = new Hono<AppEnv>()
  .use(async (c, next) => {
    requireSession(c.var.auth)
    await next()
  })

  .get('/profile', async (c) => c.json(await loadProfile(c.var.auth.user.id)))

  /** Which news about pull requests reaches the inbox. */
  .get('/notifications', async (c) => c.json(await loadNotificationSettings(c.var.auth.user.id)))
  .patch('/notifications', jsonBody(notificationBody), async (c) => {
    const userId = c.var.auth.user.id
    const changes = c.req.valid('json')
    if (Object.keys(changes).length > 0) {
      await db
        .insert(notificationSettings)
        .values({ userId, ...changes })
        .onConflictDoUpdate({ target: notificationSettings.userId, set: changes })
    }
    return c.json(await loadNotificationSettings(userId))
  })

  /** Read through sync. */
  .patch(
    '/preferences',
    bodyLimit({
      maxSize: MAX_PREFERENCES_BYTES,
      onError: () => {
        throw new ApiError(413, 'too_large', 'That theme is too large.')
      },
    }),
    jsonBody(preferencesBody),
    async (c) => {
      const userId = c.var.auth.user.id
      const changes = c.req.valid('json')
      if (Object.keys(changes).length > 0) {
        await db
          .insert(userPreferences)
          .values({ userId, ...changes })
          .onConflictDoUpdate({ target: userPreferences.userId, set: changes })
      }
      return c.body(null, 204)
    },
  )

  /** Changes any of the name, username, job title and email. Answers with the updated session. */
  .patch('/', jsonBody(profileBody), async (c) => {
    const auth = c.var.auth
    const input = c.req.valid('json')
    const changes: { name?: string; email?: string; username?: string; jobTitle?: string | null } = {}
    if (input.name !== undefined && input.name !== auth.user.name) changes.name = input.name
    if (input.username !== undefined) changes.username = input.username
    if (input.jobTitle !== undefined) changes.jobTitle = input.jobTitle || null
    if (input.email !== undefined && input.email !== auth.user.email) {
      if (!auth.hasPassword) {
        throw new ApiError(400, 'no_password', 'Set a password before changing your email.')
      }
      await requirePassword(c, auth.user.id, input.currentPassword)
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
        // Only one of the two unique fields can have been sent with a new value that clashes.
        if (changes.email !== undefined && (changes.username === undefined || (await emailTaken(changes.email, auth.user.id)))) {
          throw new ApiError(409, 'email_taken', 'An account with this email already exists.')
        }
        throw new ApiError(409, 'username_taken', 'That username is taken. Try another.')
      }
      throw error
    }
  })

  /** Sets the profile picture from a `data:` URL holding a PNG, JPEG or WebP. */
  .put('/avatar', jsonBody(avatarBody), async (c) => {
    const upload = readImageUpload(c.req.valid('json').image)
    if (!upload) throw new ApiError(400, 'invalid_request', 'Choose a PNG, JPEG or WebP image.')
    if (upload.size > MAX_AVATAR_BYTES) throw new ApiError(400, 'invalid_request', 'That image is too large.')
    const userId = c.var.auth.user.id
    const picture = { contentType: upload.contentType, data: upload.data }
    await db.transaction(async (tx) => {
      await tx
        .insert(userAvatars)
        .values({ userId, ...picture })
        .onConflictDoUpdate({ target: userAvatars.userId, set: picture })
      await tx.update(users).set({ avatarUpdatedAt: new Date() }).where(eq(users.id, userId))
    })
    return c.json(await loadProfile(userId))
  })

  .delete('/avatar', async (c) => {
    const userId = c.var.auth.user.id
    await db.transaction(async (tx) => {
      await tx.delete(userAvatars).where(eq(userAvatars.userId, userId))
      await tx.update(users).set({ avatarUpdatedAt: null }).where(eq(users.id, userId))
    })
    return c.json(await loadProfile(userId))
  })

  /** Changes the password and signs the account out everywhere except here. */
  .post('/password', jsonBody(passwordBody), async (c) => {
    const { user } = c.var.auth
    const sessionId = requireSession(c.var.auth)
    const input = c.req.valid('json')
    if (c.var.auth.hasPassword) await requirePassword(c, user.id, input.currentPassword)
    const passwordHash = await hashPassword(input.newPassword)
    await db.transaction(async (tx) => {
      await tx.update(users).set({ passwordHash }).where(eq(users.id, user.id))
      await tx.delete(sessions).where(and(eq(sessions.userId, user.id), ne(sessions.id, sessionId)))
    })
    return c.body(null, 204)
  })

  /** Where the account is signed in, most recently used first. */
  .get('/sessions', async (c) => {
    const sessionId = requireSession(c.var.auth)
    const rows = await db
      .select({
        id: sessions.id,
        userAgent: sessions.userAgent,
        ipAddress: sessions.ipAddress,
        createdAt: sessions.createdAt,
        lastActiveAt: sessions.lastActiveAt,
      })
      .from(sessions)
      .where(and(eq(sessions.userId, c.var.auth.user.id), gt(sessions.expiresAt, new Date())))
      .orderBy(desc(sql`coalesce(${sessions.lastActiveAt}, ${sessions.createdAt})`))
    return c.json(rows.map((row) => ({ ...row, current: row.id === sessionId })))
  })

  /** Signs the account out on one other device. */
  .delete('/sessions/:id', async (c) => {
    const sessionId = requireSession(c.var.auth)
    const id = c.req.param('id')
    if (id === sessionId) {
      throw new ApiError(400, 'invalid_request', 'To end the session you are using, log out instead.')
    }
    const removed = z.uuid().safeParse(id).success
      ? await db
          .delete(sessions)
          .where(and(eq(sessions.id, id), eq(sessions.userId, c.var.auth.user.id)))
          .returning({ id: sessions.id })
      : []
    if (removed.length === 0) throw notFound('Session')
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

/** Serves profile pictures to signed-in users. Mounted at `/users`. */
export const userRoutes = new Hono<AppEnv>().get('/:id/avatar', async (c) => {
  const id = c.req.param('id')
  const [avatar] = z.uuid().safeParse(id).success
    ? await db.select().from(userAvatars).where(eq(userAvatars.userId, id))
    : []
  if (!avatar) throw notFound('Picture')
  return c.body(Buffer.from(avatar.data, 'base64'), 200, {
    'Content-Type': avatar.contentType,
    // The address carries a version, so a browser can keep each one for good.
    'Cache-Control': 'private, max-age=31536000, immutable',
    'X-Content-Type-Options': 'nosniff',
  })
})
