import { and, eq, exists, inArray, or, sql } from 'drizzle-orm'
import { Hono } from 'hono'
import { z } from 'zod'
import { keepUploads } from '../attachments.ts'
import { personOf, seesProject, seesTeam, stopSharingHidden } from '../access.ts'
import { type AppEnv, type Auth, refuseGuests, requireOwner, requireSession } from '../auth.ts'
import type { Transaction } from '../connections/lock.ts'
import { db } from '../db/client.ts'
import { instanceSettings, issues, projectTeams, projects, teams, users, workspaceMembers } from '../db/schema.ts'
import { ApiError, jsonBody, notFound } from '../http.ts'
import { isUniqueViolation } from './auth.ts'

export const PROJECT_STATUSES = ['planned', 'in_progress', 'completed', 'cancelled'] as const

const fields = {
  name: z.string().trim().min(1).max(60),
  description: z.string().max(20_000),
  status: z.enum(PROJECT_STATUSES),
  leadId: z.uuid().nullable(),
  targetDate: z.iso.date().nullable(),
  /** The teams the project belongs to. When updating, replaces the whole set. */
  teamIds: z.array(z.uuid()).max(50),
}
const createBody = z.object({
  name: fields.name,
  description: fields.description.optional(),
  status: fields.status.optional(),
  leadId: fields.leadId.optional(),
  targetDate: fields.targetDate.optional(),
  teamIds: fields.teamIds.optional(),
})
const updateBody = z.object(fields).partial()
const publicBody = z.object({ isPublic: z.boolean() })

/**
 * Projects with their lead, teams and how far along they are. With `teamId`, only projects
 * that belong to that team or have issues in it, counting only that team's issues. What is in teams that the
 * person does not see is left out everywhere.
 */
async function loadProjects(auth: Auth, options: { id?: string; teamId?: string } = {}) {
  const who = personOf(auth)
  const inScope = and(
    eq(issues.projectId, projects.id),
    seesTeam(who, issues.teamId),
    options.teamId ? eq(issues.teamId, options.teamId) : undefined,
  )
  const rows = await db
    .select({
      id: projects.id,
      name: projects.name,
      description: projects.description,
      status: projects.status,
      targetDate: projects.targetDate,
      publicSince: projects.publicSince,
      createdAt: projects.createdAt,
      leadId: projects.leadId,
      leadName: users.name,
      issueCount: sql<number>`(select count(*)::int from ${issues} where ${inScope})`,
      doneCount: sql<number>`(select count(*)::int from ${issues} where ${and(inScope, eq(issues.status, 'done'))})`,
    })
    .from(projects)
    .leftJoin(users, eq(users.id, projects.leadId))
    .where(
      and(
        eq(projects.workspaceId, auth.workspace.id),
        seesProject(who),
        options.id ? eq(projects.id, options.id) : undefined,
        options.teamId
          ? or(
              exists(
                db
                  .select({ one: sql`1` })
                  .from(projectTeams)
                  .where(and(eq(projectTeams.projectId, projects.id), eq(projectTeams.teamId, options.teamId), seesTeam(who, projectTeams.teamId))),
              ),
              exists(db.select({ one: sql`1` }).from(issues).where(inScope)),
            )
          : undefined,
      ),
    )
    .orderBy(projects.name)
  if (rows.length === 0) return []

  const links = await db
    .select({ projectId: projectTeams.projectId, id: teams.id, name: teams.name, key: teams.key })
    .from(projectTeams)
    .innerJoin(teams, eq(teams.id, projectTeams.teamId))
    .where(
      and(
        seesTeam(who, teams.id),
        inArray(
          projectTeams.projectId,
          rows.map((row) => row.id),
        ),
      ),
    )
    .orderBy(teams.name)

  return rows.map(({ leadId, leadName, ...project }) => ({
    ...project,
    lead: leadId && leadName ? { id: leadId, name: leadName } : null,
    teams: links
      .filter((link) => link.projectId === project.id)
      .map(({ projectId: _projectId, ...team }) => team),
  }))
}

/**
 * Checks that these are teams the person sees and returns their ids without repeats. Nobody can make them private
 * until the transaction ends.
 */
async function requireTeams(tx: Transaction, auth: Auth, teamIds: string[] | undefined) {
  if (teamIds === undefined) return undefined
  const unique = [...new Set(teamIds)]
  if (unique.length === 0) return unique
  await tx
    .select({ id: teams.id })
    .from(teams)
    .where(and(eq(teams.workspaceId, auth.workspace.id), inArray(teams.id, unique)))
    .orderBy(teams.id)
    .for('share')
  const found = await tx
    .select({ id: teams.id })
    .from(teams)
    .where(and(seesTeam(personOf(auth), teams.id), inArray(teams.id, unique)))
  if (found.length !== unique.length) {
    throw new ApiError(400, 'invalid_request', 'teamIds: one or more teams do not exist.')
  }
  return unique
}

/**
 * Records that a project belongs to a team, because one of the team's issues is in it now. Does nothing if it
 * already does. Nor in two cases where nobody asked to change who sees the project: a private team must not take a
 * project of no team away from everyone, and no team may show others a project whose teams are all private.
 * Lock the team, and then the project, before: otherwise either can be just changing.
 */
export async function linkProjectToTeam(database: Transaction, projectId: string, teamId: string) {
  await database.execute(sql`
    insert into ${projectTeams} (project_id, team_id)
    select ${projectId}::uuid, id from ${teams}
      where id = ${teamId} and (
        exists (select 1 from ${projectTeams} linked join ${teams} present on present.id = linked.team_id where linked.project_id = ${projectId} and not present.is_private)
        or (not is_private and not exists (select 1 from ${projectTeams} linked where linked.project_id = ${projectId}))
      )
    on conflict do nothing
  `)
}

async function requireLead(auth: Auth, leadId: string | null | undefined) {
  if (!leadId) return
  const [member] = await db
    .select({ userId: workspaceMembers.userId })
    .from(workspaceMembers)
    .where(and(eq(workspaceMembers.workspaceId, auth.workspace.id), eq(workspaceMembers.userId, leadId)))
  if (!member) throw new ApiError(400, 'invalid_request', 'leadId: not a member of this workspace.')
}

const nameTaken = () => new ApiError(409, 'name_taken', 'A project with this name already exists.')

/** Projects: named pieces of work that issues from any team can belong to. */
export const projectRoutes = new Hono<AppEnv>()
  .get('/', async (c) => {
    const teamId = c.req.query('teamId')
    if (teamId !== undefined && !z.uuid().safeParse(teamId).success) {
      throw new ApiError(400, 'invalid_request', 'teamId: must be a team id.')
    }
    return c.json(await loadProjects(c.var.auth, { teamId }))
  })

  .get('/:id', async (c) => {
    const id = c.req.param('id')
    const [project] = z.uuid().safeParse(id).success ? await loadProjects(c.var.auth, { id }) : []
    if (!project) throw notFound('Project')
    return c.json(project)
  })

  .post('/', refuseGuests, jsonBody(createBody), async (c) => {
    const auth = c.var.auth
    const { teamIds, ...input } = c.req.valid('json')
    await requireLead(auth, input.leadId)
    const id = await db.transaction(async (tx) => {
      const linked = await requireTeams(tx, auth, teamIds)
      const [created] = await tx
        .insert(projects)
        .values({ workspaceId: auth.workspace.id, ...input })
        // The unique constraint on (workspace, name) decides, so two requests at once cannot both win.
        .onConflictDoNothing()
        .returning({ id: projects.id })
      if (!created) throw nameTaken()
      await keepUploads(tx, auth.workspace.id, input.description ?? '')
      if (linked?.length) {
        await tx.insert(projectTeams).values(linked.map((teamId) => ({ projectId: created.id, teamId })))
      }
      return created.id
    })
    const [project] = await loadProjects(auth, { id })
    return c.json(project, 201)
  })

  .patch('/:id', refuseGuests, jsonBody(updateBody), async (c) => {
    const auth = c.var.auth
    const id = c.req.param('id')
    const { teamIds, ...changes } = c.req.valid('json')
    if (!z.uuid().safeParse(id).success) throw notFound('Project')
    const [existing] = await db
      .select({ id: projects.id })
      .from(projects)
      .where(and(eq(projects.id, id), eq(projects.workspaceId, auth.workspace.id), seesProject(personOf(auth))))
    if (!existing) throw notFound('Project')
    await requireLead(auth, changes.leadId)

    try {
      await db.transaction(async (tx) => {
        const linked = await requireTeams(tx, auth, teamIds)
        if (Object.keys(changes).length > 0) {
          await tx.update(projects).set(changes).where(eq(projects.id, id))
          await keepUploads(tx, auth.workspace.id, changes.description ?? '')
        }
        if (linked !== undefined) {
          // The teams they cannot see stay, and are not mentioned.
          await tx.delete(projectTeams).where(and(eq(projectTeams.projectId, id), seesTeam(personOf(auth), projectTeams.teamId)))
          if (linked.length) {
            await tx.insert(projectTeams).values(linked.map((teamId) => ({ projectId: id, teamId }))).onConflictDoNothing()
          }
          const [seen] = await tx.select({ id: projects.id }).from(projects).where(and(eq(projects.id, id), seesProject(personOf(auth))))
          if (!seen) throw new ApiError(400, 'invalid_request', 'teamIds: you could no longer see the project then. Keep one of your teams.')
          await stopSharingHidden(tx, eq(projects.id, id))
        }
      })
    } catch (error) {
      if (isUniqueViolation(error)) throw nameTaken()
      throw error
    }
    const [project] = await loadProjects(auth, { id })
    return c.json(project)
  })

  /** Shows the project and its issues to anyone on the internet, or stops that. See `public.ts`. */
  .put('/:id/public', requireOwner, jsonBody(publicBody), async (c) => {
    const auth = c.var.auth
    requireSession(auth)
    const id = c.req.param('id')
    const { isPublic } = c.req.valid('json')
    if (!z.uuid().safeParse(id).success) throw notFound('Project')
    await db.transaction(async (tx) => {
      if (isPublic) {
        // Locked, so that an administrator who forbids it meanwhile also takes this project back.
        const [settings] = await tx.select({ isAllowed: instanceSettings.allowPublicProjects }).from(instanceSettings).for('share')
        if (!settings?.isAllowed) {
          throw new ApiError(403, 'public_projects_off', 'An administrator has to allow public projects first.')
        }
        // Then its teams stay as they are until it is shared, or whoever changes them sees that it is. See `stopSharingHidden`.
        await tx.select({ id: projects.id }).from(projects).where(and(eq(projects.id, id), eq(projects.workspaceId, auth.workspace.id))).for('no key update')
        const [shown] = await tx.select({ id: projects.id }).from(projects).where(and(eq(projects.id, id), seesProject(personOf(auth)), seesProject('public')))
        const [seen] = await tx.select({ id: projects.id }).from(projects).where(and(eq(projects.id, id), seesProject(personOf(auth))))
        if (seen && !shown) throw new ApiError(409, 'private_teams', 'All teams of this project are private, so it cannot be shared.')
      }
      const [changed] = await tx
        .update(projects)
        .set(
          isPublic
            ? {
                publicSince: sql`coalesce(${projects.publicSince}, now())`,
                publishedById: sql`coalesce(${projects.publishedById}, ${auth.user.id})`,
              }
            : { publicSince: null, publishedById: null },
        )
        .where(and(eq(projects.id, id), eq(projects.workspaceId, auth.workspace.id), seesProject(personOf(auth))))
        .returning({ id: projects.id })
      if (!changed) throw notFound('Project')
    })
    const [project] = await loadProjects(auth, { id })
    return c.json(project)
  })
