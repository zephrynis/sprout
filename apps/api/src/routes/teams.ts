import { and, eq, sql } from 'drizzle-orm'
import { Hono } from 'hono'
import { z } from 'zod'
import type { AppEnv, Auth } from '../auth.ts'
import { readImageUpload } from '../avatar.ts'
import { db } from '../db/client.ts'
import { teamMembers, teams, users, workspaceMembers } from '../db/schema.ts'
import { ApiError, jsonBody, notFound } from '../http.ts'

const NEW_TEAM_COLORS = ['#22d3ee', '#f87171', '#a3e635', '#c084fc', '#fbbf24']

const TEAM_ICONS = ['terminal', 'palette', 'flame', 'lifebuoy', 'coin', 'settings', 'flag'] as const

/** As a `data:` URL, so about 40 KB. Every list of teams carries their icons, so they have to be small. */
const MAX_ICON_LENGTH = 55_000

const teamIcon = z.union(
  [
    z.enum(TEAM_ICONS),
    z.string().regex(new RegExp('^\\p{RGI_Emoji}$', 'v')),
    z.string().max(MAX_ICON_LENGTH).refine((value) => readImageUpload(value) !== null),
  ],
  'Use the name of an icon, one emoji, or a PNG, JPEG or WebP image of up to 40 KB.',
)

const teamName = z.string().trim().min(1).max(60)

const createTeamBody = z.object({
  name: teamName,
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

const updateTeamBody = z
  .object({
    name: teamName,
    icon: teamIcon,
    color: z.string().toLowerCase().regex(/^#[0-9a-f]{6}$/, 'Use a hex colour, such as #22d3ee.'),
    closeOnMerge: z.boolean(),
  })
  .partial()

const teamColumns = {
  id: teams.id,
  name: teams.name,
  key: teams.key,
  icon: teams.icon,
  color: teams.color,
  closeOnMerge: teams.closeOnMerge,
}

/** The workspace's teams, or only the one with `id`, with whether the signed-in user has joined them. */
function loadTeams({ user, workspace }: Auth, id?: string) {
  return db
    .select({ ...teamColumns, joined: sql<boolean>`${teamMembers.userId} is not null` })
    .from(teams)
    .leftJoin(teamMembers, and(eq(teamMembers.teamId, teams.id), eq(teamMembers.userId, user.id)))
    .where(and(eq(teams.workspaceId, workspace.id), id ? eq(teams.id, id) : undefined))
    .orderBy(teams.createdAt)
}

async function requireTeam(auth: Auth, id: string) {
  const [team] = z.uuid().safeParse(id).success ? await loadTeams(auth, id) : []
  if (!team) throw notFound('Team')
  return team
}

/**
 * Teams do not limit access: anyone in the workspace can work with every team, and so can also
 * change one and who is in it.
 */
export const teamRoutes = new Hono<AppEnv>()
  .get('/', async (c) => c.json(await loadTeams(c.var.auth)))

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

  .patch('/:id', jsonBody(updateTeamBody), async (c) => {
    const team = await requireTeam(c.var.auth, c.req.param('id'))
    const changes = c.req.valid('json')
    if (Object.keys(changes).length > 0) {
      await db.update(teams).set(changes).where(eq(teams.id, team.id))
    }
    return c.json({ ...team, ...changes })
  })

  .post('/:id/join', async (c) => {
    const team = await requireTeam(c.var.auth, c.req.param('id'))
    // Joining twice is harmless.
    await db.insert(teamMembers).values({ teamId: team.id, userId: c.var.auth.user.id }).onConflictDoNothing()
    return c.json({ ...team, joined: true })
  })

  /** Only ends the membership. The team stays, even without members, and so does everything in it. */
  .post('/:id/leave', async (c) => {
    const team = await requireTeam(c.var.auth, c.req.param('id'))
    // Leaving a team you are not in is harmless.
    await db.delete(teamMembers).where(and(eq(teamMembers.teamId, team.id), eq(teamMembers.userId, c.var.auth.user.id)))
    return c.json({ ...team, joined: false })
  })

  .get('/:id/members', async (c) => {
    const team = await requireTeam(c.var.auth, c.req.param('id'))
    const rows = await db
      .select({ id: users.id, name: users.name })
      .from(teamMembers)
      .innerJoin(users, eq(users.id, teamMembers.userId))
      .where(eq(teamMembers.teamId, team.id))
      .orderBy(users.name)
    return c.json(rows)
  })

  /** Adds someone from the workspace to the team. Adding them twice is harmless. */
  .put('/:id/members/:userId', async (c) => {
    const team = await requireTeam(c.var.auth, c.req.param('id'))
    const userId = c.req.param('userId')
    if (!z.uuid().safeParse(userId).success) throw notFound('Member')
    const [member] = await db
      .select({ userId: workspaceMembers.userId })
      .from(workspaceMembers)
      .where(and(eq(workspaceMembers.workspaceId, c.var.auth.workspace.id), eq(workspaceMembers.userId, userId)))
    if (!member) throw notFound('Member')
    await db.insert(teamMembers).values({ teamId: team.id, userId }).onConflictDoNothing()
    return c.body(null, 204)
  })

  /** Takes someone out of the team, or yourself. Their issues stay assigned to them. */
  .delete('/:id/members/:userId', async (c) => {
    const team = await requireTeam(c.var.auth, c.req.param('id'))
    const userId = c.req.param('userId')
    if (!z.uuid().safeParse(userId).success) throw notFound('Member')
    await db.delete(teamMembers).where(and(eq(teamMembers.teamId, team.id), eq(teamMembers.userId, userId)))
    return c.body(null, 204)
  })
