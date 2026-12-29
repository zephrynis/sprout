import { eq, like, sql } from 'drizzle-orm'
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
import type { Transaction } from '../connections/lock.ts'
import { type Database, db } from '../db/client.ts'
import { labels, oidcProviders, users, workspaceMembers, workspaces } from '../db/schema.ts'
import { getSettings } from '../settings.ts'
import { ApiError, jsonBody } from '../http.ts'
import { LIMITS, addressOf, clearAttempts, countAttempt } from '../rate-limit.ts'
import { oidcRoutes } from './oidc.ts'

const DEFAULT_LABELS = ['Bug', 'Feature', 'Improvement']

// Trim and lower-case first, so " Sam@Example.com " is accepted and stored canonically.
export const email = z.string().trim().toLowerCase().max(254).pipe(z.email())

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

const signInBody = z
  .object({
    email,
    password: z.string().min(1).max(200),
    /** For an account that is in no workspace: the name of one to create, or an invite to join one. */
    workspaceName: z.string().trim().min(1).max(100).optional(),
    inviteToken: z.string().min(1).max(200).optional(),
  })
  .refine((value) => value.workspaceName === undefined || value.inviteToken === undefined, {
    message: 'Send workspaceName or inviteToken, not both.',
  })

export const sessionBody = (auth: Pick<Auth, 'user' | 'workspace' | 'role' | 'isAdmin' | 'hasPassword'>) => ({
  user: auth.user,
  workspace: auth.workspace,
  role: auth.role,
  isAdmin: auth.isAdmin,
  hasPassword: auth.hasPassword,
})

export function slugify(name: string) {
  return (
    name
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-|-$/g, '') || 'workspace'
  )
}

/** A free username made from someone's name: sam.smith, or sam.smith2 if that is taken. */
export async function generateUsername(tx: Transaction, name: string) {
  const plain = name
    .normalize('NFKD')
    .toLowerCase()
    .replace(/[^a-z0-9\s._-]/g, '')
    .replace(/[\s.]+/g, '.')
    .replace(/^[._-]+/, '')
    .slice(0, 26)
    .replace(/[._-]+$/, '')
  const base = plain.length >= 3 ? plain : plain ? `${plain}.user` : 'user'
  // Held until the account is saved, so two people with the same name do not get the same one.
  await tx.execute(sql`select pg_advisory_xact_lock(hashtext('sprout.users.username'))`)
  const rows = await tx.select({ username: users.username }).from(users).where(like(users.username, `${base}%`))
  const taken = new Set(rows.map(({ username }) => username))
  let username = base
  for (let number = 2; taken.has(username); number++) username = `${base}${number}`
  return username
}

/**
 * Whether a failed query broke a unique constraint (Postgres code 23505). Drizzle wraps the
 * driver's error, so the code is on the error's `cause`.
 */
export function isUniqueViolation(error: unknown): boolean {
  if (typeof error !== 'object' || error === null) return false
  if ('code' in error && error.code === '23505') return true
  return 'cause' in error && isUniqueViolation(error.cause)
}

/** Creates a workspace owned by `userId`, with the labels every workspace starts with. */
export async function createWorkspace(tx: Database, userId: string, name: string) {
  // A random suffix keeps slugs unique without telling anyone which names are taken.
  const slug = `${slugify(name)}-${crypto.randomUUID().slice(0, 6)}`
  const [workspace] = await tx
    .insert(workspaces)
    .values({ name, slug })
    .returning({ id: workspaces.id, name: workspaces.name, slug: workspaces.slug })
  await tx.insert(workspaceMembers).values({ workspaceId: workspace.id, userId, role: 'owner' })
  await tx.insert(labels).values(DEFAULT_LABELS.map((label) => ({ workspaceId: workspace.id, name: label })))
  return workspace
}

/** What to call the workspace made for someone who has not been asked for a name. */
export const defaultWorkspaceName = (name: string) => `${name.split(' ')[0].slice(0, 80)}'s workspace`

/** The workspace a user joined first, which is the one opened when they sign in. */
export async function firstMembership(database: Database, userId: string) {
  const [membership] = await database
    .select({
      workspace: { id: workspaces.id, name: workspaces.name, slug: workspaces.slug },
      role: workspaceMembers.role,
    })
    .from(workspaceMembers)
    .innerJoin(workspaces, eq(workspaces.id, workspaceMembers.workspaceId))
    .where(eq(workspaceMembers.userId, userId))
    .orderBy(workspaceMembers.createdAt)
    .limit(1)
  return membership
}

/**
 * The workspace to open for someone who has proved who they are. An account removed from its
 * only workspace has none, and gets into one the way a new account does: through an invite,
 * or by creating one while sign-ups are open. Every session belongs to a workspace, so
 * without either there is nothing to sign in to.
 */
async function workspaceToOpen(userId: string, choice: { workspaceName?: string; inviteToken?: string }) {
  const { allowSignUp } = await getSettings()
  return db.transaction(async (tx) => {
    // One at a time for each account, so sending the form twice does not create two workspaces.
    // Not the stronger 'update': joining a workspace elsewhere would wait for that while holding
    // the membership added below.
    await tx.select({ id: users.id }).from(users).where(eq(users.id, userId)).for('no key update')
    const membership = await firstMembership(tx, userId)
    if (membership) return membership

    if (choice.inviteToken !== undefined) {
      const invite = await findInvite(tx, choice.inviteToken)
      if (!invite) throw new ApiError(400, 'invite_invalid', 'This invite link is no longer valid.')
      // They may have joined through single sign-on since the check above.
      await tx.insert(workspaceMembers).values({ workspaceId: invite.workspace.id, userId }).onConflictDoNothing()
      return { workspace: invite.workspace, role: 'member' as const }
    }
    if (choice.workspaceName !== undefined) {
      if (!allowSignUp) {
        throw new ApiError(403, 'sign_up_disabled', 'Sign-ups are closed. Ask someone for an invite link.')
      }
      return { workspace: await createWorkspace(tx, userId, choice.workspaceName), role: 'owner' as const }
    }
    throw new ApiError(403, 'no_workspace', 'This account does not belong to a workspace.')
  })
}

/**
 * Whether a new account should be an administrator: true while the instance has none, so
 * whoever sets Sprout up can configure it.
 */
export async function noAdminYet(database: Database) {
  const admins = await database.select({ id: users.id }).from(users).where(eq(users.isAdmin, true)).limit(1)
  return admins.length === 0
}

export const authRoutes = new Hono()
  /** What the sign-in and sign-up pages need to know before anyone has signed in. */
  .get('/config', async (c) => {
    const [settings, providers] = await Promise.all([
      getSettings(),
      db
        .select({ slug: oidcProviders.slug, name: oidcProviders.name })
        .from(oidcProviders)
        .where(eq(oidcProviders.enabled, true))
        .orderBy(oidcProviders.createdAt),
    ])
    return c.json({ ...settings, providers })
  })

  .route('/oidc', oidcRoutes)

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
    countAttempt(c, LIMITS.signUpPerAddress, addressOf(c))

    const settings = await getSettings()
    if (!settings.allowPasswordSignIn) {
      throw new ApiError(403, 'password_disabled', 'Accounts here are created by signing in with single sign-on.')
    }
    if (input.workspaceName !== undefined && !settings.allowSignUp) {
      throw new ApiError(403, 'sign_up_disabled', 'Sign-ups are closed. Ask someone for an invite link.')
    }

    const [existing] = await db.select({ id: users.id }).from(users).where(eq(users.email, input.email))
    if (existing) {
      throw new ApiError(409, 'email_taken', 'An account with this email already exists.')
    }

    const passwordHash = await hashPassword(input.password)
    try {
      const created = await db.transaction(async (tx) => {
        const isAdmin = await noAdminYet(tx)
        const username = await generateUsername(tx, input.name)
        const [user] = await tx
          .insert(users)
          .values({ name: input.name, username, email: input.email, passwordHash, isAdmin })
          .returning({ id: users.id, name: users.name, email: users.email })
        const account = { user, isAdmin, hasPassword: true }

        if (input.inviteToken !== undefined) {
          const invite = await findInvite(tx, input.inviteToken)
          if (!invite) {
            throw new ApiError(400, 'invite_invalid', 'This invite link is no longer valid.')
          }
          await tx.insert(workspaceMembers).values({ workspaceId: invite.workspace.id, userId: user.id })
          await createSession(c, tx, user.id, invite.workspace.id)
          return { ...account, workspace: invite.workspace, role: 'member' as const }
        }

        const workspace = await createWorkspace(tx, user.id, input.workspaceName!)
        await createSession(c, tx, user.id, workspace.id)
        return { ...account, workspace, role: 'owner' as const }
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
    // Counted before the password is checked, so a correct guess past the limit gets nothing.
    const address = addressOf(c)
    const pair = `${input.email}|${address}`
    countAttempt(c, LIMITS.signInPerAddress, address)
    countAttempt(c, LIMITS.signInPerAccount, input.email)
    countAttempt(c, LIMITS.signInPerAccountAndAddress, pair)

    const [user] = await db.select().from(users).where(eq(users.email, input.email))

    if (!(await verifyPasswordOrDummy(input.password, user?.passwordHash ?? undefined)) || !user) {
      throw new ApiError(401, 'invalid_credentials', 'Email or password is incorrect.')
    }
    // Signing in clears this browser's strikes; the account-wide count stays, so an
    // attacker cannot reset it by also knowing a different account's password.
    clearAttempts(LIMITS.signInPerAccountAndAddress, pair)
    // Checked only once the password is known to be right, so it reveals nothing to a stranger.
    // Administrators are let through, so a broken provider cannot lock everyone out.
    if (!user.isAdmin && !(await getSettings()).allowPasswordSignIn) {
      throw new ApiError(403, 'password_disabled', 'Password sign-in is turned off here. Use single sign-on.')
    }

    // Open the workspace the user joined first; they can switch once signed in.
    const membership = await workspaceToOpen(user.id, input)
    await createSession(c, db, user.id, membership.workspace.id)
    return c.json(
      sessionBody({
        user: { id: user.id, name: user.name, email: user.email },
        workspace: membership.workspace,
        role: membership.role,
        isAdmin: user.isAdmin,
        hasPassword: true,
      }),
    )
  })

  .post('/sign-out', async (c) => {
    await endSession(c)
    return c.body(null, 204)
  })
