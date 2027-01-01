import { and, eq, inArray, isNotNull, sql } from 'drizzle-orm'
import { Hono } from 'hono'
import { z } from 'zod'
import { hasOtherManagers, isNotGuest, lockTeam, personOf, seesTeam, stopSharingHidden } from '../access.ts'
import { type AppEnv, type Auth, refuseGuests, requireSession } from '../auth.ts'
import { readImageUpload } from '../avatar.ts'
import type { Transaction } from '../connections/lock.ts'
import { db } from '../db/client.ts'
import { issues, projectTeams, projects, teamMembers, teams, users, workspaceMembers } from '../db/schema.ts'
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
  /** Whether only the people in it can see it. */
  isPrivate: z.boolean().optional(),
})

const updateTeamBody = z
  .object({
    name: teamName,
    icon: teamIcon,
    color: z.string().toLowerCase().regex(/^#[0-9a-f]{6}$/, 'Use a hex colour, such as #22d3ee.'),
    closeOnMerge: z.boolean(),
    isPrivate: z.boolean(),
    /** Has to be true to stop a team from being private that has issues in a public project. */
    confirmPublic: z.boolean(),
  })
  .partial()

const teamColumns = {
  id: teams.id,
  name: teams.name,
  key: teams.key,
  icon: teams.icon,
  color: teams.color,
  closeOnMerge: teams.closeOnMerge,
  isPrivate: teams.isPrivate,
}

/** The teams the signed-in user sees, or only the one with `id`, with whether the signed-in user has joined them. */
function loadTeams(auth: Auth, id?: string) {
  return db
    .select({ ...teamColumns, joined: sql<boolean>`${teamMembers.userId} is not null` })
    .from(teams)
    .leftJoin(teamMembers, and(eq(teamMembers.teamId, teams.id), eq(teamMembers.userId, auth.user.id)))
    .where(and(seesTeam(personOf(auth), teams.id), id ? eq(teams.id, id) : undefined))
    .orderBy(teams.createdAt)
}

async function requireTeam(auth: Auth, id: string) {
  const [team] = z.uuid().safeParse(id).success ? await loadTeams(auth, id) : []
  if (!team) throw notFound('Team')
  return team
}

/**
 * Puts someone in a team. Whether whoever does it sees the team is asked again once nobody can make it private or take
 * them out of it. Whoever is added cannot leave the workspace meanwhile either. Doing it twice is harmless.
 */
async function putIn(tx: Transaction, auth: Auth, teamId: string, userId: string) {
  await lockTeam(tx, teamId)
  const [seen] = await tx.select({ id: teams.id }).from(teams).where(and(eq(teams.id, teamId), seesTeam(personOf(auth), teams.id)))
  if (!seen) throw notFound('Team')
  const [member] = await tx
    .select({ userId: workspaceMembers.userId })
    .from(workspaceMembers)
    .where(and(eq(workspaceMembers.workspaceId, auth.workspace.id), eq(workspaceMembers.userId, userId)))
    .for('share')
  if (!member) throw notFound('Member')
  await tx.insert(teamMembers).values({ teamId, userId }).onConflictDoNothing()
}

/** Takes someone out of a team. A private one has to keep someone who can manage it. */
async function takeOut(tx: Transaction, teamId: string, userId: string) {
  const { isPrivate } = await lockTeam(tx, teamId)
  const [gone] = await tx
    .delete(teamMembers)
    .where(and(eq(teamMembers.teamId, teamId), eq(teamMembers.userId, userId)))
    .returning({ userId: teamMembers.userId })
  if (gone && isPrivate && !(await hasOtherManagers(tx, teamId, userId))) {
    throw new ApiError(409, 'last_member', 'Without this person nobody could manage this private team. Add someone else first.')
  }
}

/** Only its own people can hide a team, and show it again. */
async function changePrivacy(tx: Transaction, auth: Auth, teamId: string, isPrivate: boolean, isConfirmed: boolean | undefined) {
  const before = await lockTeam(tx, teamId)
  if (before.isPrivate === isPrivate) return
  const [own] = await tx
    .select({ userId: teamMembers.userId })
    .from(teamMembers)
    .where(and(eq(teamMembers.teamId, teamId), eq(teamMembers.userId, auth.user.id)))
  if (!own) throw new ApiError(403, 'forbidden', 'Join the team first. Only the people in it can make it private.')
  // They can have become a guest since the request came in. Nobody else may be there to manage the team.
  const [manager] = await tx.select({ id: teams.id }).from(teams).where(and(eq(teams.id, teamId), isNotGuest(personOf(auth))))
  if (!manager) throw new ApiError(403, 'forbidden', 'Guests of a workspace cannot do this.')
  if (isPrivate) return
  // Everyone in the workspace can read what was written for the team, so a person has to want it.
  requireSession(auth)
  if (isConfirmed) return
  const [shared] = await tx
    .select({ id: issues.id })
    .from(issues)
    .innerJoin(projects, eq(projects.id, issues.projectId))
    .where(and(eq(issues.teamId, teamId), isNotNull(projects.publicSince)))
    .limit(1)
  if (shared) {
    throw new ApiError(409, 'confirm_public', 'This team has issues in a public project. Confirm that anyone on the internet may read these issues and their comments.')
  }
}

/** Anyone who sees a team can change it and who is in it, except guests. See docs/team-access.md. */
export const teamRoutes = new Hono<AppEnv>()
  .get('/', async (c) => c.json(await loadTeams(c.var.auth)))

  .post('/', refuseGuests, jsonBody(createTeamBody), async (c) => {
    const { user, workspace } = c.var.auth
    const { name, key, isPrivate } = c.req.valid('json')

    const team = await db.transaction(async (tx) => {
      // Nobody can make them a guest or remove them until they are in the team. See `takeOverTeams`.
      const [creator] = await tx
        .select({ role: workspaceMembers.role })
        .from(workspaceMembers)
        .where(and(eq(workspaceMembers.workspaceId, workspace.id), eq(workspaceMembers.userId, user.id)))
        .for('share')
      if (!creator || creator.role === 'guest') throw new ApiError(403, 'forbidden', 'Guests of a workspace cannot do this.')

      const existing = await tx
        .select({ id: teams.id })
        .from(teams)
        .where(seesTeam(personOf(c.var.auth), teams.id))

      const [created] = await tx
        .insert(teams)
        .values({
          workspaceId: workspace.id,
          name,
          key,
          isPrivate,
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

  .patch('/:id', refuseGuests, jsonBody(updateTeamBody), async (c) => {
    const team = await requireTeam(c.var.auth, c.req.param('id'))
    const { confirmPublic, ...changes } = c.req.valid('json')
    if (Object.keys(changes).length > 0) {
      await db.transaction(async (tx) => {
        if (changes.isPrivate !== undefined) await changePrivacy(tx, c.var.auth, team.id, changes.isPrivate, confirmPublic)
        await tx.update(teams).set(changes).where(eq(teams.id, team.id))
        if (changes.isPrivate) {
          await stopSharingHidden(tx, inArray(projects.id, tx.select({ id: projectTeams.projectId }).from(projectTeams).where(eq(projectTeams.teamId, team.id))))
        }
      })
    }
    return c.json({ ...team, ...changes })
  })

  .post('/:id/join', async (c) => {
    const team = await requireTeam(c.var.auth, c.req.param('id'))
    await db.transaction((tx) => putIn(tx, c.var.auth, team.id, c.var.auth.user.id))
    return c.json({ ...team, joined: true })
  })

  /** Only ends the membership. The team stays, even without members unless it is private, and so does everything in it. */
  .post('/:id/leave', async (c) => {
    const team = await requireTeam(c.var.auth, c.req.param('id'))
    // Leaving a team you are not in is harmless.
    await db.transaction((tx) => takeOut(tx, team.id, c.var.auth.user.id))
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

  /** Adds someone from the workspace to the team, which lets them see a private one. Adding them twice is harmless. */
  .put('/:id/members/:userId', refuseGuests, async (c) => {
    const team = await requireTeam(c.var.auth, c.req.param('id'))
    const userId = c.req.param('userId')
    if (!z.uuid().safeParse(userId).success) throw notFound('Member')
    await db.transaction((tx) => putIn(tx, c.var.auth, team.id, userId))
    return c.body(null, 204)
  })

  /** Takes someone out of the team, or yourself. Their issues stay assigned to them. */
  .delete('/:id/members/:userId', async (c) => {
    const team = await requireTeam(c.var.auth, c.req.param('id'))
    const userId = c.req.param('userId')
    if (!z.uuid().safeParse(userId).success) throw notFound('Member')
    if (c.var.auth.role === 'guest' && userId !== c.var.auth.user.id) throw new ApiError(403, 'forbidden', 'Guests of a workspace can only take themselves out.')
    await db.transaction((tx) => takeOut(tx, team.id, userId))
    return c.body(null, 204)
  })
