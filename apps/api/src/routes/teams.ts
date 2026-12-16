import { and, eq, sql } from 'drizzle-orm'
import { Hono } from 'hono'
import { z } from 'zod'
import type { AppEnv } from '../auth.ts'
import { db } from '../db/client.ts'
import { teamMembers, teams } from '../db/schema.ts'
import { jsonBody, notFound } from '../http.ts'

const NEW_TEAM_COLORS = ['#22d3ee', '#f87171', '#a3e635', '#c084fc', '#fbbf24']

const createTeamBody = z.object({ name: z.string().trim().min(1).max(60) })

const teamColumns = {
  id: teams.id,
  name: teams.name,
  key: teams.key,
  icon: teams.icon,
  color: teams.color,
}

export const teamRoutes = new Hono<AppEnv>()
  /** Every team in the workspace, with whether the signed-in user has joined it. */
  .get('/', async (c) => {
    const { user, workspace } = c.var.auth
    const rows = await db
      .select({ ...teamColumns, joined: sql<boolean>`${teamMembers.userId} is not null` })
      .from(teams)
      .leftJoin(teamMembers, and(eq(teamMembers.teamId, teams.id), eq(teamMembers.userId, user.id)))
      .where(eq(teams.workspaceId, workspace.id))
      .orderBy(teams.createdAt)
    return c.json(rows)
  })

  .post('/', jsonBody(createTeamBody), async (c) => {
    const { user, workspace } = c.var.auth
    const { name } = c.req.valid('json')

    const team = await db.transaction(async (tx) => {
      const existing = await tx
        .select({ key: teams.key })
        .from(teams)
        .where(eq(teams.workspaceId, workspace.id))
      const taken = new Set(existing.map((row) => row.key))

      // Key: first three letters of the name, with a number added if that is taken.
      const base = name.replace(/[^a-z]/gi, '').slice(0, 3).toUpperCase() || 'TEAM'
      let key = base
      for (let suffix = 2; taken.has(key); suffix++) key = `${base}${suffix}`

      const [created] = await tx
        .insert(teams)
        .values({
          workspaceId: workspace.id,
          name,
          key,
          color: NEW_TEAM_COLORS[existing.length % NEW_TEAM_COLORS.length],
        })
        .returning(teamColumns)
      await tx.insert(teamMembers).values({ teamId: created.id, userId: user.id })
      return created
    })

    return c.json({ ...team, joined: true }, 201)
  })

  .post('/:id/join', async (c) => {
    const { user, workspace } = c.var.auth
    const [team] = await db
      .select(teamColumns)
      .from(teams)
      .where(and(eq(teams.id, c.req.param('id')), eq(teams.workspaceId, workspace.id)))
    if (!team) throw notFound('Team')

    // Joining twice is harmless.
    await db.insert(teamMembers).values({ teamId: team.id, userId: user.id }).onConflictDoNothing()
    return c.json({ ...team, joined: true })
  })
