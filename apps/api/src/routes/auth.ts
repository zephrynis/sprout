import { eq } from 'drizzle-orm'
import { Hono } from 'hono'
import { z } from 'zod'
import {
  type Auth,
  createSession,
  endSession,
  hashPassword,
  readAuth,
  verifyPasswordOrDummy,
} from '../auth.ts'
import { db } from '../db/client.ts'
import { labels, users, workspaceMembers, workspaces } from '../db/schema.ts'
import { ApiError, jsonBody } from '../http.ts'

const DEFAULT_LABELS = ['Bug', 'Feature', 'Improvement']

// Trim and lower-case first, so " Sam@Example.com " is accepted and stored canonically.
const email = z.string().trim().toLowerCase().max(254).pipe(z.email())

const signUpBody = z.object({
  name: z.string().trim().min(1).max(100),
  email,
  password: z.string().min(8).max(200),
  workspaceName: z.string().trim().min(1).max(100),
})

const signInBody = z.object({
  email,
  password: z.string().min(1).max(200),
})

const sessionBody = (auth: Pick<Auth, 'user' | 'workspace'>) => ({
  user: auth.user,
  workspace: auth.workspace,
})

function slugify(name: string) {
  return (
    name
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-|-$/g, '') || 'workspace'
  )
}

/** Postgres error code for a unique-constraint violation. */
const isUniqueViolation = (error: unknown) =>
  typeof error === 'object' && error !== null && 'code' in error && error.code === '23505'

export const authRoutes = new Hono()
  .get('/session', async (c) => {
    const auth = await readAuth(c)
    if (!auth) throw new ApiError(401, 'unauthenticated', 'Not signed in.')
    return c.json(sessionBody(auth))
  })

  .post('/sign-up', jsonBody(signUpBody), async (c) => {
    const input = c.req.valid('json')

    const [existing] = await db.select({ id: users.id }).from(users).where(eq(users.email, input.email))
    if (existing) {
      throw new ApiError(409, 'email_taken', 'An account with this email already exists.')
    }

    const passwordHash = await hashPassword(input.password)
    try {
      const created = await db.transaction(async (tx) => {
        const [user] = await tx
          .insert(users)
          .values({ name: input.name, email: input.email, passwordHash })
          .returning({ id: users.id, name: users.name, email: users.email })
        // A random suffix keeps slugs unique without telling anyone which names are taken.
        const slug = `${slugify(input.workspaceName)}-${crypto.randomUUID().slice(0, 6)}`
        const [workspace] = await tx
          .insert(workspaces)
          .values({ name: input.workspaceName, slug })
          .returning({ id: workspaces.id, name: workspaces.name, slug: workspaces.slug })
        await tx.insert(workspaceMembers).values({ workspaceId: workspace.id, userId: user.id })
        await tx
          .insert(labels)
          .values(DEFAULT_LABELS.map((name) => ({ workspaceId: workspace.id, name })))
        await createSession(c, tx, user.id, workspace.id)
        return { user, workspace }
      })
      return c.json(sessionBody(created), 201)
    } catch (error) {
      // Two sign-ups with the same email at once: the check above passed for both.
      if (isUniqueViolation(error)) {
        throw new ApiError(409, 'email_taken', 'An account with this email already exists.')
      }
      throw error
    }
  })

  .post('/sign-in', jsonBody(signInBody), async (c) => {
    const input = c.req.valid('json')
    const [user] = await db.select().from(users).where(eq(users.email, input.email))

    if (!(await verifyPasswordOrDummy(input.password, user?.passwordHash)) || !user) {
      throw new ApiError(401, 'invalid_credentials', 'Email or password is incorrect.')
    }

    // A user belongs to one workspace for now; this picks it.
    const [workspace] = await db
      .select({ id: workspaces.id, name: workspaces.name, slug: workspaces.slug })
      .from(workspaceMembers)
      .innerJoin(workspaces, eq(workspaces.id, workspaceMembers.workspaceId))
      .where(eq(workspaceMembers.userId, user.id))
      .orderBy(workspaceMembers.createdAt)
      .limit(1)
    if (!workspace) {
      throw new ApiError(403, 'no_workspace', 'This account does not belong to a workspace.')
    }

    await createSession(c, db, user.id, workspace.id)
    return c.json(
      sessionBody({ user: { id: user.id, name: user.name, email: user.email }, workspace }),
    )
  })

  .post('/sign-out', async (c) => {
    await endSession(c)
    return c.body(null, 204)
  })
