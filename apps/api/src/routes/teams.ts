import { and, eq, sql } from 'drizzle-orm'
import { Hono } from 'hono'
import { z } from 'zod'
import type { AppEnv } from '../auth.ts'
import { db } from '../db/client.ts'
import { teamMembers, teams } from '../db/schema.ts'
import { ApiError, jsonBody, notFound } from '../http.ts'

const NEW_TEAM_COLORS = ['#22d3ee', '#f87171', '#a3e635', '#c084fc', '#fbbf24']

const createTeamBody = z.object({
  name: z.string().trim().min(1).max(60),
  /**
   * The team's ID, chosen by whoever creates it: 2 to 10 letters and digits.
   * It prefixes the team's issue keys (`ENG-142`) and appears in its URLs.
   * Stored upper-case, so IDs that differ only by case count as the same.
   */
  key: z
    .string()
    .trim()
    .regex(/^[A-Za-z0-9]{2,10}$/, 'Use 2 to 10 letters and digits.')
    .transform((value) => value.toUpperCase()),
})

const teamColumns = {
  id: teams.id,
  name: teams.name,
  key: teams.key,
  icon: teams.icon,
  color: teams.color,
}

async function findTeam(id: string, workspaceId: string) {
  const [team] = await db
    .select(teamColumns)
    .from(teams)
    .where(and(eq(teams.id, id), eq(teams.workspaceId, workspaceId)))
  if (!team) throw notFound('Team')
  return team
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
    const { name, key } = c.req.valid('json')

    const team = await db.transaction(async (tx) => {
      const existing = await tx
        .select({ id: teams.id })
        .from(teams)
        .where(eq(teams.workspaceId, workspace.id))

      const [created] = await tx
        .insert(teams)
        .values({
          workspaceId: workspace.id,
          name,
          key,
          color: NEW_TEAM_COLORS[existing.length % NEW_TEAM_COLORS.length],
        })
        // The unique constraint on (workspace, key) decides, so two requests at once cannot both win.
        .onConflictDoNothing()
        .returning(teamColumns)
      if (!created) {
        throw new ApiError(409, 'key_taken', `Another team already uses the ID ${key}.`)
      }
      await tx.insert(teamMembers).values({ teamId: created.id, userId: user.id })
      return created
    })

    return c.json({ ...team, joined: true }, 201)
  })

  .post('/:id/join', async (c) => {
    const { user, workspace } = c.var.auth
    const team = await findTeam(c.req.param('id'), workspace.id)
    // Joining twice is harmless.
    await db.insert(teamMembers).values({ teamId: team.id, userId: user.id }).onConflictDoNothing()
    return c.json({ ...team, joined: true })
  })

  /** Only ends the membership. The team stays, even without members, and so does everything in it. */
  .post('/:id/leave', async (c) => {
    const { user, workspace } = c.var.auth
    const team = await findTeam(c.req.param('id'), workspace.id)
    // Leaving a team you are not in is harmless.
    await db.delete(teamMembers).where(and(eq(teamMembers.teamId, team.id), eq(teamMembers.userId, user.id)))
    return c.json({ ...team, joined: false })
  })
