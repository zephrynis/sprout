import { and, eq } from 'drizzle-orm'
import { Hono } from 'hono'
import { z } from 'zod'
import {
  type Auth,
  createSession,
  endSession,
  findInvite,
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

const signUpBody = z
  .object({
    name: z.string().trim().min(1).max(100),
    email,
    password: z.string().min(8).max(200),
    /** Creates a new workspace with this name... */
    workspaceName: z.string().trim().min(1).max(100).optional(),
    /** ...or joins the workspace this invite link belongs to. */
    inviteToken: z.string().min(1).max(200).optional(),
  })
  .refine((value) => (value.workspaceName === undefined) !== (value.inviteToken === undefined), {
    message: 'Send either workspaceName or inviteToken.',
  })

const signInBody = z.object({
  email,
  password: z.string().min(1).max(200),
})

export const sessionBody = (auth: Pick<Auth, 'user' | 'workspace' | 'role'>) => ({
  user: auth.user,
  workspace: auth.workspace,
  role: auth.role,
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

  /** What an invite link leads to, so the sign-up page can say which workspace is being joined. */
  .get('/invites/:token', async (c) => {
    const invite = await findInvite(db, c.req.param('token'))
    if (!invite) throw new ApiError(404, 'invite_invalid', 'This invite link is no longer valid.')
    return c.json({ workspace: { name: invite.workspace.name } })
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

        if (input.inviteToken !== undefined) {
          const invite = await findInvite(tx, input.inviteToken)
          if (!invite) {
            throw new ApiError(400, 'invite_invalid', 'This invite link is no longer valid.')
          }
          await tx.insert(workspaceMembers).values({ workspaceId: invite.workspace.id, userId: user.id })
          await createSession(c, tx, user.id, invite.workspace.id)
          return { user, workspace: invite.workspace, role: 'member' as const }
        }

        // A random suffix keeps slugs unique without telling anyone which names are taken.
        const slug = `${slugify(input.workspaceName!)}-${crypto.randomUUID().slice(0, 6)}`
        const [workspace] = await tx
          .insert(workspaces)
          .values({ name: input.workspaceName!, slug })
          .returning({ id: workspaces.id, name: workspaces.name, slug: workspaces.slug })
        await tx
          .insert(workspaceMembers)
          .values({ workspaceId: workspace.id, userId: user.id, role: 'owner' })
        await tx
          .insert(labels)
          .values(DEFAULT_LABELS.map((name) => ({ workspaceId: workspace.id, name })))
        await createSession(c, tx, user.id, workspace.id)
        return { user, workspace, role: 'owner' as const }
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

    // Open the workspace the user joined first; they can switch once signed in.
    const [membership] = await db
      .select({
        workspace: { id: workspaces.id, name: workspaces.name, slug: workspaces.slug },
        role: workspaceMembers.role,
      })
      .from(workspaceMembers)
      .innerJoin(workspaces, eq(workspaces.id, workspaceMembers.workspaceId))
      .where(and(eq(workspaceMembers.userId, user.id)))
      .orderBy(workspaceMembers.createdAt)
      .limit(1)
    if (!membership) {
      throw new ApiError(403, 'no_workspace', 'This account does not belong to a workspace.')
    }

    await createSession(c, db, user.id, membership.workspace.id)
    return c.json(
      sessionBody({
        user: { id: user.id, name: user.name, email: user.email },
        workspace: membership.workspace,
        role: membership.role,
      }),
    )
  })

  .post('/sign-out', async (c) => {
    await endSession(c)
    return c.body(null, 204)
  })
