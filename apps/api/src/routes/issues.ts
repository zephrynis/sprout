import { type SQL, and, asc, eq, inArray, sql } from 'drizzle-orm'
import { Hono } from 'hono'
import { z } from 'zod'
import type { AppEnv, Auth } from '../auth.ts'
import { type Database, db } from '../db/client.ts'
import {
  issueEvents,
  issueLabels,
  issues,
  labels,
  projects,
  teams,
  users,
  workspaceMembers,
} from '../db/schema.ts'
import { ApiError, jsonBody, notFound } from '../http.ts'
import { STATUS_NAME, addComment } from '../issue-changes.ts'
import { notify } from '../notify.ts'
import { pullRequestsOf } from '../pulls/links.ts'
import { linkProjectToTeam } from './projects.ts'

const STATUSES = ['backlog', 'todo', 'in_progress', 'done'] as const
const PRIORITIES = ['none', 'urgent', 'high', 'medium', 'low'] as const

const uuid = z.uuid()
const title = z.string().trim().min(1).max(300)
const description = z.string().max(50_000)
const deadline = z.iso.date()
const attachments = z
  .array(z.object({ name: z.string().min(1).max(255), size: z.number().int().nonnegative() }))
  .max(20)

const createIssueBody = z.object({
  teamId: uuid,
  title,
  description: description.optional(),
  status: z.enum(STATUSES).optional(),
  priority: z.enum(PRIORITIES).optional(),
  assigneeId: uuid.nullable().optional(),
  projectId: uuid.nullable().optional(),
  deadline: deadline.nullable().optional(),
  labelIds: z.array(uuid).max(50).optional(),
})

const updateIssueBody = z
  .object({
    title,
    description,
    status: z.enum(STATUSES),
    priority: z.enum(PRIORITIES),
    assigneeId: uuid.nullable(),
    projectId: uuid.nullable(),
    deadline: deadline.nullable(),
    labelIds: z.array(uuid).max(50),
    /** Has to be true to move the issue into a public project. */
    confirmPublic: z.boolean(),
  })
  .partial()

const commentBody = z
  .object({
    body: z.string().trim().max(20_000),
    attachments: attachments.default([]),
    /** Set to reply to a comment instead of adding a new one. */
    parentId: uuid.optional(),
  })
  .refine((value) => value.body !== '' || value.attachments.length > 0, {
    message: 'Write a comment or attach a file.',
  })

// ---------------------------------------------------------------------------
// Reading

const issueColumns = {
  id: issues.id,
  key: issues.key,
  teamId: issues.teamId,
  title: issues.title,
  description: issues.description,
  status: issues.status,
  priority: issues.priority,
  deadline: issues.deadline,
  createdAt: issues.createdAt,
  updatedAt: issues.updatedAt,
  assigneeId: issues.assigneeId,
  assigneeName: users.name,
  projectId: issues.projectId,
  projectName: projects.name,
}

async function loadIssues(database: Database, where: SQL | undefined) {
  const rows = await database
    .select(issueColumns)
    .from(issues)
    .leftJoin(users, eq(users.id, issues.assigneeId))
    .leftJoin(projects, eq(projects.id, issues.projectId))
    .where(where)
    .orderBy(asc(issues.createdAt))
  if (rows.length === 0) return []

  const labelRows = await database
    .select({ issueId: issueLabels.issueId, id: labels.id, name: labels.name })
    .from(issueLabels)
    .innerJoin(labels, eq(labels.id, issueLabels.labelId))
    .where(
      inArray(
        issueLabels.issueId,
        rows.map((row) => row.id),
      ),
    )
    .orderBy(labels.name)

  return rows.map(({ assigneeId, assigneeName, projectId, projectName, ...issue }) => ({
    ...issue,
    assignee: assigneeId && assigneeName ? { id: assigneeId, name: assigneeName } : null,
    project: projectId && projectName ? { id: projectId, name: projectName } : null,
    labels: labelRows
      .filter((label) => label.issueId === issue.id)
      .map(({ id, name }) => ({ id, name })),
  }))
}

/** An issue's timeline, oldest first, with replies nested under the comment they answer. */
export async function loadActivity(database: Database, issueId: string) {
  const rows = await database
    .select({
      id: issueEvents.id,
      parentId: issueEvents.parentId,
      type: issueEvents.type,
      actorId: issueEvents.actorId,
      actorName: users.name,
      /** Set if an agent did it for the actor. Clients have to show that. */
      agentRunId: issueEvents.agentRunId,
      target: issueEvents.target,
      body: issueEvents.body,
      attachments: issueEvents.attachments,
      createdAt: issueEvents.createdAt,
    })
    .from(issueEvents)
    .leftJoin(users, eq(users.id, issueEvents.actorId))
    .where(eq(issueEvents.issueId, issueId))
    .orderBy(asc(issueEvents.createdAt), asc(issueEvents.id))

  const events = rows.map(({ parentId, actorId, actorName, ...event }) => ({
    ...event,
    parentId,
    // The actor is null if their account has since been deleted.
    actor: actorId && actorName ? { id: actorId, name: actorName } : null,
  }))

  return events
    .filter((event) => event.parentId === null)
    .map(({ parentId: _parentId, ...event }) => ({
      ...event,
      replies: events
        .filter((reply) => reply.parentId === event.id)
        .map(({ parentId: _replyParent, type: _type, target: _target, ...reply }) => reply),
    }))
}

async function loadIssueDetail(database: Database, auth: Auth, key: string) {
  const [issue] = await loadIssues(
    database,
    and(eq(issues.workspaceId, auth.workspace.id), eq(issues.key, key)),
  )
  if (!issue) throw notFound('Issue')
  return { ...issue, activity: await loadActivity(database, issue.id), pullRequests: await pullRequestsOf(database, issue.id) }
}

// ---------------------------------------------------------------------------
// Checks that ids sent by the client belong to the caller's workspace

async function requireMember(database: Database, workspaceId: string, userId: string) {
  const [member] = await database
    .select({ id: users.id, name: users.name })
    .from(workspaceMembers)
    .innerJoin(users, eq(users.id, workspaceMembers.userId))
    .where(and(eq(workspaceMembers.workspaceId, workspaceId), eq(workspaceMembers.userId, userId)))
  if (!member) throw new ApiError(400, 'invalid_request', 'assigneeId: not a member of this workspace.')
  return member
}

async function requireLabels(database: Database, workspaceId: string, labelIds: string[]) {
  const unique = [...new Set(labelIds)]
  if (unique.length === 0) return []
  const found = await database
    .select({ id: labels.id, name: labels.name })
    .from(labels)
    .where(and(eq(labels.workspaceId, workspaceId), inArray(labels.id, unique)))
  if (found.length !== unique.length) {
    throw new ApiError(400, 'invalid_request', 'labelIds: one or more labels do not exist.')
  }
  return found
}

async function requireProject(database: Database, workspaceId: string, projectId: string) {
  const [project] = await database
    .select({ publicSince: projects.publicSince })
    .from(projects)
    .where(and(eq(projects.workspaceId, workspaceId), eq(projects.id, projectId)))
  if (!project) throw new ApiError(400, 'invalid_request', 'projectId: project does not exist.')
  return project
}

/** Moving an issue into a public project shows everyone what was written for the workspace, comments included, so a person has to want it. */
function requireConsentToPublish(auth: Auth, isConfirmed: boolean | undefined) {
  if (auth.sessionId === null) {
    throw new ApiError(
      403,
      'forbidden',
      'This project is public, so moving an issue into it would show the issue and its comments to anyone on the internet. Only a person signed in to Sprout in a browser can do that.',
    )
  }
  if (!isConfirmed) {
    throw new ApiError(409, 'confirm_public', 'This project is public. Confirm that anyone on the internet may read this issue and its comments.')
  }
}

// ---------------------------------------------------------------------------
// Routes

export const issueRoutes = new Hono<AppEnv>()
  /** Issues in the workspace, optionally for one team or one project. List items carry no activity. */
  .get('/', async (c) => {
    const teamId = c.req.query('teamId')
    const projectId = c.req.query('projectId')
    if (teamId !== undefined && !uuid.safeParse(teamId).success) {
      throw new ApiError(400, 'invalid_request', 'teamId: must be a team id.')
    }
    if (projectId !== undefined && !uuid.safeParse(projectId).success) {
      throw new ApiError(400, 'invalid_request', 'projectId: must be a project id.')
    }
    const rows = await loadIssues(
      db,
      and(
        eq(issues.workspaceId, c.var.auth.workspace.id),
        teamId ? eq(issues.teamId, teamId) : undefined,
        projectId ? eq(issues.projectId, projectId) : undefined,
      ),
    )
    return c.json(rows)
  })

  .get('/:key', async (c) => c.json(await loadIssueDetail(db, c.var.auth, c.req.param('key'))))

  .post('/', jsonBody(createIssueBody), async (c) => {
    const auth = c.var.auth
    const input = c.req.valid('json')

    const key = await db.transaction(async (tx) => {
      // Claim the next number and read the key prefix in one statement, so two
      // issues created at once can never get the same number.
      const [team] = await tx
        .update(teams)
        .set({ nextIssueNumber: sql`${teams.nextIssueNumber} + 1` })
        .where(and(eq(teams.id, input.teamId), eq(teams.workspaceId, auth.workspace.id)))
        .returning({ key: teams.key, next: teams.nextIssueNumber })
      if (!team) throw new ApiError(400, 'invalid_request', 'teamId: team does not exist.')

      const assignee = input.assigneeId
        ? await requireMember(tx, auth.workspace.id, input.assigneeId)
        : null
      const chosenLabels = await requireLabels(tx, auth.workspace.id, input.labelIds ?? [])
      if (input.projectId) {
        await requireProject(tx, auth.workspace.id, input.projectId)
        // The project now has work in this team, so it shows under the team too.
        await linkProjectToTeam(tx, input.projectId, input.teamId)
      }

      const [issue] = await tx
        .insert(issues)
        .values({
          workspaceId: auth.workspace.id,
          teamId: input.teamId,
          key: `${team.key}-${team.next - 1}`,
          title: input.title,
          description: input.description ?? '',
          status: input.status ?? 'todo',
          priority: input.priority ?? 'none',
          assigneeId: input.assigneeId ?? null,
          projectId: input.projectId ?? null,
          deadline: input.deadline ?? null,
          createdById: auth.user.id,
        })
        .returning({ id: issues.id, key: issues.key })

      if (chosenLabels.length > 0) {
        await tx
          .insert(issueLabels)
          .values(chosenLabels.map((label) => ({ issueId: issue.id, labelId: label.id })))
      }
      await tx.insert(issueEvents).values({ issueId: issue.id, type: 'created', actorId: auth.user.id })
      if (assignee) {
        const [assigned] = await tx
          .insert(issueEvents)
          .values({ issueId: issue.id, type: 'assigned', actorId: auth.user.id, target: assignee.name })
          .returning({ id: issueEvents.id })
        await notify(tx, {
          workspaceId: auth.workspace.id,
          issueId: issue.id,
          eventId: assigned.id,
          type: 'assignment',
          actorId: auth.user.id,
          recipients: [assignee.id],
        })
      }
      return issue.key
    })

    return c.json(await loadIssueDetail(db, auth, key), 201)
  })

  .patch('/:key', jsonBody(updateIssueBody), async (c) => {
    const auth = c.var.auth
    const key = c.req.param('key')
    const input = c.req.valid('json')

    await db.transaction(async (tx) => {
      // Lock the row so concurrent edits record their timeline entries against the right "before".
      const [current] = await tx
        .select({
          id: issues.id,
          teamId: issues.teamId,
          projectId: issues.projectId,
          status: issues.status,
          assigneeId: issues.assigneeId,
          createdById: issues.createdById,
        })
        .from(issues)
        .where(and(eq(issues.workspaceId, auth.workspace.id), eq(issues.key, key)))
        .for('update')
      if (!current) throw notFound('Issue')

      const events: (typeof issueEvents.$inferInsert)[] = []
      const record = (type: 'status_changed' | 'assigned' | 'labeled', target: string) =>
        events.push({ issueId: current.id, type, actorId: auth.user.id, target })

      if (input.status && input.status !== current.status) {
        record('status_changed', STATUS_NAME[input.status])
      }
      if (input.assigneeId && input.assigneeId !== current.assigneeId) {
        const member = await requireMember(tx, auth.workspace.id, input.assigneeId)
        record('assigned', member.name)
      }
      if (input.projectId) {
        const project = await requireProject(tx, auth.workspace.id, input.projectId)
        if (project.publicSince && input.projectId !== current.projectId) requireConsentToPublish(auth, input.confirmPublic)
        await linkProjectToTeam(tx, input.projectId, current.teamId)
      }

      if (input.labelIds) {
        const chosen = await requireLabels(tx, auth.workspace.id, input.labelIds)
        const before = await tx
          .select({ labelId: issueLabels.labelId })
          .from(issueLabels)
          .where(eq(issueLabels.issueId, current.id))
        const had = new Set(before.map((row) => row.labelId))
        for (const label of chosen) if (!had.has(label.id)) record('labeled', label.name)

        await tx.delete(issueLabels).where(eq(issueLabels.issueId, current.id))
        if (chosen.length > 0) {
          await tx
            .insert(issueLabels)
            .values(chosen.map((label) => ({ issueId: current.id, labelId: label.id })))
        }
      }

      const { labelIds: _labelIds, confirmPublic: _confirmPublic, ...columns } = input
      await tx
        .update(issues)
        .set({ ...columns, updatedAt: new Date() })
        .where(eq(issues.id, current.id))
      if (events.length === 0) return

      const recorded = await tx
        .insert(issueEvents)
        .values(events)
        .returning({ id: issueEvents.id, type: issueEvents.type })
      // `undefined` means the request did not touch the assignee.
      const assigneeAfter = input.assigneeId === undefined ? current.assigneeId : input.assigneeId
      for (const event of recorded) {
        if (event.type !== 'assigned' && event.type !== 'status_changed') continue
        await notify(tx, {
          workspaceId: auth.workspace.id,
          issueId: current.id,
          eventId: event.id,
          type: event.type === 'assigned' ? 'assignment' : 'status',
          actorId: auth.user.id,
          recipients:
            event.type === 'assigned' ? [assigneeAfter] : [assigneeAfter, current.createdById],
        })
      }
    })

    return c.json(await loadIssueDetail(db, auth, key))
  })

  .delete('/:key', async (c) => {
    const removed = await db
      .delete(issues)
      .where(and(eq(issues.workspaceId, c.var.auth.workspace.id), eq(issues.key, c.req.param('key'))))
      .returning({ id: issues.id })
    if (removed.length === 0) throw notFound('Issue')
    return c.body(null, 204)
  })

  /** Adds a comment, or a reply when `parentId` is given. Returns the updated issue. */
  .post('/:key/comments', jsonBody(commentBody), async (c) => {
    const auth = c.var.auth
    const key = c.req.param('key')
    const input = c.req.valid('json')

    const [issue] = await db
      .select({ id: issues.id, workspaceId: issues.workspaceId, assigneeId: issues.assigneeId, createdById: issues.createdById })
      .from(issues)
      .where(and(eq(issues.workspaceId, auth.workspace.id), eq(issues.key, key)))
    if (!issue) throw notFound('Issue')

    let parentComment: { id: string; actorId: string | null } | null = null
    if (input.parentId) {
      const [parent] = await db
        .select({ parentId: issueEvents.parentId, actorId: issueEvents.actorId })
        .from(issueEvents)
        .where(and(eq(issueEvents.id, input.parentId), eq(issueEvents.issueId, issue.id)))
      if (!parent) throw new ApiError(400, 'invalid_request', 'parentId: comment does not exist.')
      // Threads are one level deep.
      if (parent.parentId) throw new ApiError(400, 'invalid_request', 'parentId: cannot reply to a reply.')
      parentComment = { id: input.parentId, actorId: parent.actorId }
    }

    await db.transaction((tx) => addComment(tx, issue, { body: input.body, attachments: input.attachments, parent: parentComment }, { userId: auth.user.id }))

    return c.json(await loadIssueDetail(db, auth, key), 201)
  })
