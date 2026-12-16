import { randomBytes } from 'node:crypto'
import { and, eq, gt, inArray } from 'drizzle-orm'
import { Hono } from 'hono'
import { z } from 'zod'
import { avatarUrl } from '../avatar.ts'
import { type AppEnv, findInvite, hashToken, requireOwner, requireSession } from '../auth.ts'
import { db } from '../db/client.ts'
import {
  apiTokens,
  issues,
  oauthGrants,
  sessions,
  teamMembers,
  teams,
  users,
  workspaceInvites,
  workspaceMembers,
  workspaces,
} from '../db/schema.ts'
import { ApiError, jsonBody, notFound } from '../http.ts'
import { sessionBody } from './auth.ts'

const INVITE_DAYS = 7

const switchBody = z.object({ workspaceId: z.uuid() })
const acceptBody = z.object({ token: z.string().min(1).max(200) })

/** The caller's membership of a workspace, with the workspace's details. */
async function membershipOf(userId: string, workspaceId: string) {
  const [membership] = await db
    .select({
      workspace: { id: workspaces.id, name: workspaces.name, slug: workspaces.slug },
      role: workspaceMembers.role,
    })
    .from(workspaceMembers)
    .innerJoin(workspaces, eq(workspaces.id, workspaceMembers.workspaceId))
    .where(and(eq(workspaceMembers.userId, userId), eq(workspaceMembers.workspaceId, workspaceId)))
  return membership
}

/** Workspaces the user belongs to, the people in the current one, and invite links to it. */
export const workspaceRoutes = new Hono<AppEnv>()
  .get('/workspaces', async (c) => {
    const rows = await db
      .select({
        id: workspaces.id,
        name: workspaces.name,
        slug: workspaces.slug,
        role: workspaceMembers.role,
      })
      .from(workspaceMembers)
      .innerJoin(workspaces, eq(workspaces.id, workspaceMembers.workspaceId))
      .where(eq(workspaceMembers.userId, c.var.auth.user.id))
      .orderBy(workspaceMembers.createdAt)
    return c.json(rows)
  })

  /** Points the current session at another of the user's workspaces. */
  .post('/workspaces/switch', jsonBody(switchBody), async (c) => {
    const { user } = c.var.auth
    const sessionId = requireSession(c.var.auth)
    const membership = await membershipOf(user.id, c.req.valid('json').workspaceId)
    if (!membership) throw notFound('Workspace')
    await db
      .update(sessions)
      .set({ workspaceId: membership.workspace.id })
      .where(eq(sessions.id, sessionId))
    return c.json(sessionBody({ ...c.var.auth, ...membership }))
  })

  /** Joins the workspace an invite link belongs to and switches the session to it. */
  .post('/invites/accept', jsonBody(acceptBody), async (c) => {
    const { user } = c.var.auth
    const sessionId = requireSession(c.var.auth)
    const invite = await findInvite(db, c.req.valid('json').token)
    if (!invite) throw new ApiError(400, 'invite_invalid', 'This invite link is no longer valid.')

    // Accepting an invite to a workspace you are already in just switches to it.
    await db
      .insert(workspaceMembers)
      .values({ workspaceId: invite.workspace.id, userId: user.id })
      .onConflictDoNothing()
    await db
      .update(sessions)
      .set({ workspaceId: invite.workspace.id })
      .where(eq(sessions.id, sessionId))

    const membership = await membershipOf(user.id, invite.workspace.id)
    return c.json(sessionBody({ ...c.var.auth, ...membership! }))
  })

  .get('/members', async (c) => {
    const rows = await db
      .select({
        id: users.id,
        name: users.name,
        email: users.email,
        username: users.username,
        jobTitle: users.jobTitle,
        avatarUpdatedAt: users.avatarUpdatedAt,
        role: workspaceMembers.role,
        joinedAt: workspaceMembers.createdAt,
      })
      .from(workspaceMembers)
      .innerJoin(users, eq(users.id, workspaceMembers.userId))
      .where(eq(workspaceMembers.workspaceId, c.var.auth.workspace.id))
      .orderBy(users.name)
    return c.json(
      rows.map(({ avatarUpdatedAt, ...member }) => ({ ...member, avatarUrl: avatarUrl(member.id, avatarUpdatedAt) })),
    )
  })

  .delete('/members/:userId', requireOwner, async (c) => {
    const { user, workspace } = c.var.auth
    const userId = c.req.param('userId')
    if (userId === user.id) {
      throw new ApiError(400, 'invalid_request', 'You cannot remove yourself from the workspace.')
    }

    await db.transaction(async (tx) => {
      const removed = await tx
        .delete(workspaceMembers)
        .where(
          and(
            eq(workspaceMembers.workspaceId, workspace.id),
            eq(workspaceMembers.userId, userId),
            // Owners can only be removed by leaving, which is not built yet.
            eq(workspaceMembers.role, 'member'),
          ),
        )
        .returning({ userId: workspaceMembers.userId })
      if (removed.length === 0) throw notFound('Member')

      // Take them out of this workspace's teams and issues, and end their sessions, API tokens and connected apps in it.
      const teamIds = tx.select({ id: teams.id }).from(teams).where(eq(teams.workspaceId, workspace.id))
      await tx
        .delete(teamMembers)
        .where(and(eq(teamMembers.userId, userId), inArray(teamMembers.teamId, teamIds)))
      await tx
        .update(issues)
        .set({ assigneeId: null })
        .where(and(eq(issues.workspaceId, workspace.id), eq(issues.assigneeId, userId)))
      await tx
        .delete(sessions)
        .where(and(eq(sessions.workspaceId, workspace.id), eq(sessions.userId, userId)))
      await tx
        .delete(apiTokens)
        .where(and(eq(apiTokens.workspaceId, workspace.id), eq(apiTokens.userId, userId)))
      await tx
        .delete(oauthGrants)
        .where(and(eq(oauthGrants.workspaceId, workspace.id), eq(oauthGrants.userId, userId)))
    })
    return c.body(null, 204)
  })

  /** Invite links that still work. The links themselves cannot be shown again after creation. */
  .get('/invites', requireOwner, async (c) => {
    const rows = await db
      .select({
        id: workspaceInvites.id,
        createdAt: workspaceInvites.createdAt,
        expiresAt: workspaceInvites.expiresAt,
        createdBy: users.name,
      })
      .from(workspaceInvites)
      .leftJoin(users, eq(users.id, workspaceInvites.createdById))
      .where(
        and(
          eq(workspaceInvites.workspaceId, c.var.auth.workspace.id),
          gt(workspaceInvites.expiresAt, new Date()),
        ),
      )
      .orderBy(workspaceInvites.createdAt)
    return c.json(rows)
  })

  /** Creates an invite link. `token` is returned only here; the web app turns it into a URL. */
  .post('/invites', requireOwner, async (c) => {
    const { user, workspace } = c.var.auth
    const token = randomBytes(24).toString('base64url')
    const expiresAt = new Date(Date.now() + INVITE_DAYS * 24 * 60 * 60 * 1000)
    const [invite] = await db
      .insert(workspaceInvites)
      .values({ workspaceId: workspace.id, tokenHash: hashToken(token), createdById: user.id, expiresAt })
      .returning({
        id: workspaceInvites.id,
        createdAt: workspaceInvites.createdAt,
        expiresAt: workspaceInvites.expiresAt,
      })
    return c.json({ ...invite, createdBy: user.name, token }, 201)
  })

  /** Revokes an invite link. */
  .delete('/invites/:id', requireOwner, async (c) => {
    const removed = await db
      .delete(workspaceInvites)
      .where(
        and(
          eq(workspaceInvites.id, c.req.param('id')),
          eq(workspaceInvites.workspaceId, c.var.auth.workspace.id),
        ),
      )
      .returning({ id: workspaceInvites.id })
    if (removed.length === 0) throw notFound('Invite')
    return c.body(null, 204)
  })
