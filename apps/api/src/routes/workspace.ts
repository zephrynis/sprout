import { randomBytes } from 'node:crypto'
import { and, eq, gt, inArray, ne } from 'drizzle-orm'
import { Hono } from 'hono'
import { z } from 'zod'
import { personOf, seesTeam, takeOverTeams } from '../access.ts'
import { avatarUrl } from '../avatar.ts'
import { type AppEnv, findInvite, hashToken, joinThrough, requireOwner, requireSession } from '../auth.ts'
import { db } from '../db/client.ts'
import {
  apiTokens,
  issues,
  oauthGrants,
  sessions,
  teamMembers,
  teams,
  users,
  workspaceInviteTeams,
  workspaceInvites,
  workspaceMembers,
  workspaces,
} from '../db/schema.ts'
import { ApiError, jsonBody, notFound } from '../http.ts'
import { sessionBody } from './auth.ts'

const INVITE_DAYS = 7

const switchBody = z.object({ workspaceId: z.uuid() })
const roleBody = z.object({ role: z.enum(['member', 'guest']) })
const inviteBody = z
  .object({
    role: z.enum(['member', 'guest']).default('member'),
    /** The teams a guest gets. Members see all that are not private anyway, and join them by themselves. */
    teamIds: z.array(z.uuid()).max(50).default([]),
  })
  .refine(({ role, teamIds }) => (role === 'guest') === teamIds.length > 0, { path: ['teamIds'], message: 'Name at least one team for a guest, and none for a member.' })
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
    const invite = await db.transaction(async (tx) => {
      const found = await findInvite(tx, c.req.valid('json').token)
      if (!found) throw new ApiError(400, 'invite_invalid', 'This invite link is no longer valid.')
      // Accepting an invite to a workspace you are already in just switches to it.
      await joinThrough(tx, found, user.id)
      await tx.update(sessions).set({ workspaceId: found.workspace.id }).where(eq(sessions.id, sessionId))
      return found
    })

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
      rows.map(({ avatarUpdatedAt, email, ...member }) => ({
        ...member,
        /** Null for guests, who only learn the names of the others. */
        email: c.var.auth.role === 'guest' && member.id !== c.var.auth.user.id ? null : email,
        avatarUrl: avatarUrl(member.id, avatarUpdatedAt),
      })),
    )
  })

  /** Makes a member a guest, who keeps only the teams they are in, or a guest a member. */
  .patch('/members/:userId', requireOwner, jsonBody(roleBody), async (c) => {
    const { user, workspace } = c.var.auth
    const userId = c.req.param('userId')
    const { role } = c.req.valid('json')
    if (!z.uuid().safeParse(userId).success) throw notFound('Member')
    await db.transaction(async (tx) => {
      if (role === 'guest') await takeOverTeams(tx, { userId, workspaceId: workspace.id }, user.id)
      const changed = await tx
        .update(workspaceMembers)
        .set({ role })
        // Owners stay owners: there is no way to become one again.
        .where(and(eq(workspaceMembers.workspaceId, workspace.id), eq(workspaceMembers.userId, userId), ne(workspaceMembers.role, 'owner')))
        .returning({ userId: workspaceMembers.userId })
      if (changed.length === 0) throw notFound('Member')
    })
    return c.body(null, 204)
  })

  .delete('/members/:userId', requireOwner, async (c) => {
    const { user, workspace } = c.var.auth
    const userId = c.req.param('userId')
    if (userId === user.id) {
      throw new ApiError(400, 'invalid_request', 'You cannot remove yourself from the workspace.')
    }

    if (!z.uuid().safeParse(userId).success) throw notFound('Member')
    await db.transaction(async (tx) => {
      await takeOverTeams(tx, { userId, workspaceId: workspace.id }, user.id)
      const removed = await tx
        .delete(workspaceMembers)
        .where(
          and(
            eq(workspaceMembers.workspaceId, workspace.id),
            eq(workspaceMembers.userId, userId),
            // Owners can only be removed by leaving, which is not built yet.
            ne(workspaceMembers.role, 'owner'),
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
        role: workspaceInvites.role,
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
    const given = await db
      .select({ inviteId: workspaceInviteTeams.inviteId, id: teams.id, name: teams.name, key: teams.key })
      .from(workspaceInviteTeams)
      .innerJoin(teams, eq(teams.id, workspaceInviteTeams.teamId))
      // Another owner can have invited someone to a team that this one does not see.
      .where(and(eq(teams.workspaceId, c.var.auth.workspace.id), seesTeam(personOf(c.var.auth), teams.id)))
      .orderBy(teams.name)
    return c.json(rows.map((row) => ({ ...row, teams: given.filter(({ inviteId }) => inviteId === row.id).map(({ inviteId: _, ...team }) => team) })))
  })

  /** Creates an invite link. `token` is returned only here; the web app turns it into a URL. */
  .post('/invites', requireOwner, async (c) => {
    const { user, workspace } = c.var.auth
    // It took no body before there were guests.
    const hasBody = (await c.req.text()) !== ''
    const sent = hasBody
      ? await c.req.json().catch(() => {
          throw new ApiError(400, 'invalid_request', 'The body is not valid JSON.')
        })
      : {}
    const input = inviteBody.safeParse(sent)
    if (!input.success) throw new ApiError(400, 'invalid_request', input.error.issues.map(({ path, message }) => [...path, message].join(': '))[0])
    const { role, teamIds } = input.data
    const given =
      teamIds.length > 0
        ? await db
            .select({ id: teams.id, name: teams.name, key: teams.key })
            .from(teams)
            .where(and(inArray(teams.id, teamIds), seesTeam(personOf(c.var.auth), teams.id)))
            .orderBy(teams.name)
        : []
    if (given.length < new Set(teamIds).size) throw new ApiError(400, 'invalid_request', 'teamIds: one or more teams do not exist.')
    const token = randomBytes(24).toString('base64url')
    const expiresAt = new Date(Date.now() + INVITE_DAYS * 24 * 60 * 60 * 1000)
    const invite = await db.transaction(async (tx) => {
      const [created] = await tx
        .insert(workspaceInvites)
        .values({ workspaceId: workspace.id, tokenHash: hashToken(token), createdById: user.id, role, expiresAt })
        .returning({
          id: workspaceInvites.id,
          createdAt: workspaceInvites.createdAt,
          expiresAt: workspaceInvites.expiresAt,
          role: workspaceInvites.role,
        })
      if (given.length > 0) await tx.insert(workspaceInviteTeams).values(given.map(({ id }) => ({ inviteId: created.id, teamId: id })))
      return created
    })
    return c.json({ ...invite, teams: given, createdBy: user.name, token }, 201)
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
