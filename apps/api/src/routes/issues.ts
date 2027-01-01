import { type SQL, and, asc, eq, inArray, notInArray, or, sql } from 'drizzle-orm'
import { alias } from 'drizzle-orm/pg-core'
import { Hono } from 'hono'
import { bodyLimit } from 'hono/body-limit'
import { getMimeType } from 'hono/utils/mime'
import { z } from 'zod'
import { MAX_ATTACHMENT_BYTES, claimUploads, findShown, keepUploads, rangeOf, removeFiles, startUpload, storage } from '../attachments.ts'
import { type Person, type Reader, personOf, seesKey, seesProject, seesTeam, whoSees } from '../access.ts'
import type { AppEnv, Auth } from '../auth.ts'
import type { Transaction } from '../connections/lock.ts'
import { type Database, db } from '../db/client.ts'
import {
  issueEvents,
  issueLabels,
  issueStatuses,
  issues,
  labels,
  projects,
  pullRequests,
  teams,
  uploads,
  users,
  workspaceMembers,
} from '../db/schema.ts'
import { ApiError, jsonBody, notFound } from '../http.ts'
import {
  RELATION_TYPES,
  type RelationType,
  addComment,
  announceMentions,
  deleteIssue,
  isIssue,
  lockHierarchy,
  relationsOf,
  requireParent,
  requireStatus,
  setRelation,
} from '../issue-changes.ts'
import { notify } from '../notify.ts'
import { pullRequestsOf } from '../pulls/links.ts'
import { linkProjectToTeam } from './projects.ts'
import { STATUS_CATEGORIES } from './statuses.ts'

const PRIORITIES = ['none', 'urgent', 'high', 'medium', 'low'] as const

const uuid = z.uuid()
const title = z.string().trim().min(1).max(300)
const description = z.string().max(50_000)
const deadline = z.iso.date()
const issueKey = z.string().trim().min(1).max(50)

const createIssueBody = z.object({
  /** Made by the client. Sending the same one twice creates one issue. */
  id: uuid.toLowerCase().optional(),
  teamId: uuid,
  title,
  description: description.optional(),
  /** One of the workspace's own statuses. */
  statusId: uuid.optional(),
  /** Or only the category, for its default status. */
  status: z.enum(STATUS_CATEGORIES).optional(),
  priority: z.enum(PRIORITIES).optional(),
  assigneeId: uuid.nullable().optional(),
  projectId: uuid.nullable().optional(),
  deadline: deadline.nullable().optional(),
  labelIds: z.array(uuid).max(50).optional(),
  /** Makes it a sub-issue of this one. */
  parentKey: issueKey.nullable().optional(),
})

const updateIssueBody = z
  .object({
    title,
    description,
    statusId: uuid,
    status: z.enum(STATUS_CATEGORIES),
    priority: z.enum(PRIORITIES),
    assigneeId: uuid.nullable(),
    projectId: uuid.nullable(),
    deadline: deadline.nullable(),
    labelIds: z.array(uuid).max(50),
    parentKey: issueKey.nullable(),
    /** What `description` replaces. If the issue has another one by now, nothing is changed. */
    descriptionBefore: description,
    /** Has to be true to move the issue into a public project. */
    confirmPublic: z.boolean(),
  })
  .partial()

/** What the other issue is to the one in the address. */
const relationBody = z.object({ type: z.enum(RELATION_TYPES) })

const tooLarge = `A file can be at most ${MAX_ATTACHMENT_BYTES / 1024 / 1024} MB.`
const uploadBody = z.object({
  name: z.string().min(1).max(255),
  size: z.number().int().nonnegative().max(MAX_ATTACHMENT_BYTES, tooLarge),
})

const commentBody = z
  .object({
    body: z.string().trim().max(20_000),
    /** Uploads to this issue that no comment has yet. */
    attachmentIds: z.array(uuid).max(20).default([]),
    /** Set to reply to a comment instead of adding a new one. */
    parentId: uuid.optional(),
  })
  .refine((value) => value.body !== '' || value.attachmentIds.length > 0, {
    message: 'Write a comment or attach a file.',
  })

// ---------------------------------------------------------------------------
// Reading

const parents = alias(issues, 'parents')
const subIssues = alias(issues, 'sub_issues')

const issueColumns = {
  id: issues.id,
  key: issues.key,
  teamId: issues.teamId,
  title: issues.title,
  description: issues.description,
  status: issues.status,
  statusId: issueStatuses.id,
  statusName: issueStatuses.name,
  statusPosition: issueStatuses.position,
  priority: issues.priority,
  deadline: issues.deadline,
  createdAt: issues.createdAt,
  updatedAt: issues.updatedAt,
  assigneeId: issues.assigneeId,
  assigneeName: users.name,
  projectId: issues.projectId,
  projectName: projects.name,
  parentId: parents.id,
  parentKey: parents.key,
  parentTitle: parents.title,
  parentStatus: parents.status,
}

/** Of the issues that match, those the person sees. */
async function loadIssues(database: Database, who: Person, matches: SQL | undefined) {
  const where = and(eq(issues.workspaceId, who.workspaceId), seesTeam(who, issues.teamId), matches)
  const rows = await database
    .select(issueColumns)
    .from(issues)
    .innerJoin(issueStatuses, eq(issueStatuses.id, issues.statusId))
    .leftJoin(users, eq(users.id, issues.assigneeId))
    .leftJoin(projects, and(eq(projects.id, issues.projectId), seesProject(who)))
    // It can be in a team that they do not see.
    .leftJoin(parents, and(eq(parents.id, issues.parentId), eq(parents.workspaceId, issues.workspaceId), seesTeam(who, parents.teamId)))
    .where(where)
    .orderBy(asc(issues.createdAt))
  if (rows.length === 0) return []

  const progress = await database
    .select({
      parentId: subIssues.parentId,
      total: sql<number>`count(*)::int`,
      done: sql<number>`(count(*) filter (where ${subIssues.status} = 'done'))::int`,
    })
    .from(subIssues)
    .innerJoin(issues, and(eq(issues.id, subIssues.parentId), eq(issues.workspaceId, subIssues.workspaceId)))
    .where(and(where, seesTeam(who, subIssues.teamId)))
    .groupBy(subIssues.parentId)
  const progressOf = new Map(progress.map((row) => [row.parentId, row]))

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

  return rows.map(({ assigneeId, assigneeName, projectId, projectName, parentId, parentKey, parentTitle, parentStatus, ...issue }) => ({
    ...issue,
    assignee: assigneeId && assigneeName ? { id: assigneeId, name: assigneeName } : null,
    project: projectId && projectName ? { id: projectId, name: projectName } : null,
    labels: labelRows
      .filter((label) => label.issueId === issue.id)
      .map(({ id, name }) => ({ id, name })),
    parent:
      parentId && parentKey && parentTitle && parentStatus
        ? { id: parentId, key: parentKey, title: parentTitle, status: parentStatus }
        : null,
    subIssueCount: progressOf.get(issue.id)?.total ?? 0,
    subIssueDoneCount: progressOf.get(issue.id)?.done ?? 0,
  }))
}

/** An issue's timeline, oldest first and without what names an issue that the reader does not see, with replies nested under the comment they answer. */
export async function loadActivity(database: Database, who: Reader, issueId: string, key: string) {
  const namesNoIssue = notInArray(issueEvents.type, [
    ...(['parent_set', 'parent_removed'] as const),
    ...RELATION_TYPES.flatMap((type) => [`${type}_added`, `${type}_removed`] as const),
  ])
  const rows = await database
    .select({
      id: issueEvents.id,
      parentId: issueEvents.parentId,
      type: issueEvents.type,
      actorId: issueEvents.actorId,
      actorName: users.name,
      /** Set if an agent did it for the actor. Clients have to show that. */
      agentRunId: issueEvents.agentRunId,
      /** Set if merging it did this. */
      mergedPullRequest: { id: pullRequests.id, number: pullRequests.number },
      target: issueEvents.target,
      body: issueEvents.body,
      attachments: issueEvents.attachments,
      createdAt: issueEvents.createdAt,
    })
    .from(issueEvents)
    .leftJoin(users, eq(users.id, issueEvents.actorId))
    .leftJoin(pullRequests, eq(pullRequests.id, issueEvents.pullRequestId))
    .where(and(eq(issueEvents.issueId, issueId), who === 'public' ? namesNoIssue : or(namesNoIssue, seesKey(who, issueEvents.target))))
    // What is recorded along with the creation has the same time.
    .orderBy(asc(issueEvents.createdAt), sql`${issueEvents.type} <> 'created'`, asc(issueEvents.id))

  const events = rows.map(({ parentId, actorId, actorName, attachments, ...event }) => ({
    ...event,
    parentId,
    attachments: attachments.map(({ id, name, size }) => ({ name, size, url: id ? `/api/issues/${key}/attachments/${id}` : null })),
    // The actor is null if their account has since been deleted, or if Sprout does not know who merged the pull request.
    actor: actorId && actorName ? { id: actorId, name: actorName } : null,
  }))

  return events
    .filter((event) => event.parentId === null)
    .map(({ parentId: _parentId, ...event }) => ({
      ...event,
      replies: events
        .filter((reply) => reply.parentId === event.id)
        .map(({ parentId: _replyParent, type: _type, target: _target, mergedPullRequest: _merged, ...reply }) => reply),
    }))
}

/** The sub-issues of an issue that someone sees, oldest first. */
async function loadSubIssues(database: Database, who: Person, parentId: string) {
  const rows = await database
    .select({
      id: issues.id,
      key: issues.key,
      title: issues.title,
      status: issues.status,
      statusName: issueStatuses.name,
      priority: issues.priority,
      assigneeId: issues.assigneeId,
      assigneeName: users.name,
    })
    .from(issues)
    .innerJoin(issueStatuses, eq(issueStatuses.id, issues.statusId))
    .leftJoin(users, eq(users.id, issues.assigneeId))
    .where(and(eq(issues.workspaceId, who.workspaceId), seesTeam(who, issues.teamId), eq(issues.parentId, parentId)))
    .orderBy(asc(issues.createdAt), asc(issues.id))
  return rows.map(({ assigneeId, assigneeName, ...issue }) => ({
    ...issue,
    assignee: assigneeId && assigneeName ? { id: assigneeId, name: assigneeName } : null,
  }))
}

async function loadIssueDetail(database: Database, auth: Auth, key: string) {
  const who = personOf(auth)
  const [issue] = await loadIssues(database, who, isIssue(who, key))
  if (!issue) throw notFound('Issue')
  const relations = await relationsOf(database, who, issue.id)
  const related = (type: RelationType) => relations.filter((relation) => relation.type === type).map((relation) => relation.issue)
  return {
    ...issue,
    subIssues: await loadSubIssues(database, who, issue.id),
    blockedBy: related('blocked_by'),
    blocking: related('blocking'),
    related: related('related'),
    activity: await loadActivity(database, who, issue.id, issue.key),
    pullRequests: await pullRequestsOf(database, issue.id),
  }
}

// ---------------------------------------------------------------------------
// Checks that ids sent by the client are of something the caller sees

/**
 * The issue this person has already created with an id, or null if the id is free. Refuses one that anything else has.
 * Requests with the same id take turns here. Call it before taking any other lock, so that whoever waits holds
 * nothing that the other one needs.
 */
async function findCreated(tx: Transaction, auth: Auth, id: string) {
  await tx.execute(sql`select pg_advisory_xact_lock(hashtext('sprout.issues.id'), hashtext(${id}))`)
  const [issue] = await tx
    .select({ key: issues.key, workspaceId: issues.workspaceId, createdById: issues.createdById })
    .from(issues)
    .where(eq(issues.id, id))
  if (!issue) return null
  if (issue.workspaceId !== auth.workspace.id || issue.createdById !== auth.user.id) {
    throw new ApiError(409, 'id_taken', 'This id is already in use. Send a new one.')
  }
  return issue
}

async function requireIssue(auth: Auth, keyOrId: string) {
  const [issue] = await db
    .select({ id: issues.id, workspaceId: issues.workspaceId, assigneeId: issues.assigneeId, createdById: issues.createdById })
    .from(issues)
    .where(isIssue(personOf(auth), keyOrId))
  if (!issue) throw notFound('Issue')
  return issue
}

/** The id of the issue that a file is uploaded for. It can also be one that nothing has yet, for an issue that is still being written. */
async function requireUploadTarget(auth: Auth, keyOrId: string) {
  if (uuid.safeParse(keyOrId).success) {
    const [issue] = await db.select({ id: issues.id }).from(issues).where(eq(issues.id, keyOrId))
    if (!issue) return keyOrId.toLowerCase()
  }
  return (await requireIssue(auth, keyOrId)).id
}

/** A file attached to a comment of the issue, or shown within any text. Then the issue in its address may be gone, or was never created. */
async function findFile(auth: Auth, keyOrId: string, id: string) {
  if (!uuid.safeParse(id).success) return
  const shown = await findShown(personOf(auth), id.toLowerCase())
  if (shown) return shown
  const issue = await requireIssue(auth, keyOrId)
  const [event] = await db
    .select({ attachments: issueEvents.attachments })
    .from(issueEvents)
    .where(and(eq(issueEvents.issueId, issue.id), sql`${issueEvents.attachments} @> ${JSON.stringify([{ id }])}::jsonb`))
  return event?.attachments.find((candidate) => candidate.id === id)
}

/** Someone who can be given an issue of this team. */
async function requireMember(database: Database, workspaceId: string, teamId: string, userId: string) {
  const [member] = await database
    .select({ id: users.id, name: users.name })
    .from(workspaceMembers)
    .innerJoin(users, eq(users.id, workspaceMembers.userId))
    .where(and(eq(workspaceMembers.workspaceId, workspaceId), eq(workspaceMembers.userId, userId)))
  if (!member) throw new ApiError(400, 'invalid_request', 'assigneeId: not a member of this workspace.')
  if (!(await whoSees(database, { id: teamId }, [userId])).has(userId)) {
    throw new ApiError(400, 'invalid_request', `assigneeId: ${member.name} cannot see the team of this issue. Add them to the team first.`)
  }
  return member
}

async function requireLabels(database: Database, workspaceId: string, labelIds: string[]) {
  const unique = [...new Set(labelIds)]
  if (unique.length === 0) return []
  const found = await database
    .select({ id: labels.id, name: labels.name })
    .from(labels)
    .where(and(eq(labels.workspaceId, workspaceId), inArray(labels.id, unique)))
    // Nobody deletes them before the issue has them.
    .orderBy(labels.id)
    .for('key share')
  if (found.length !== unique.length) {
    throw new ApiError(400, 'invalid_request', 'labelIds: one or more labels do not exist.')
  }
  return found
}

/** Nobody can share the project or change its teams until the transaction ends. */
async function requireProject(tx: Transaction, who: Person, projectId: string) {
  const [project] = await tx
    .select({ publicSince: projects.publicSince })
    .from(projects)
    .where(and(eq(projects.workspaceId, who.workspaceId), eq(projects.id, projectId), seesProject(who)))
    .for('share')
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
  /** Issues in the teams the caller sees, optionally for one team, one project or one parent. List items carry no activity. */
  .get('/', async (c) => {
    const teamId = c.req.query('teamId')
    const projectId = c.req.query('projectId')
    if (teamId !== undefined && !uuid.safeParse(teamId).success) {
      throw new ApiError(400, 'invalid_request', 'teamId: must be a team id.')
    }
    if (projectId !== undefined && !uuid.safeParse(projectId).success) {
      throw new ApiError(400, 'invalid_request', 'projectId: must be a project id.')
    }
    const parentKey = c.req.query('parentKey')
    let parentId: string | undefined
    if (parentKey !== undefined) {
      const [parent] = await db
        .select({ id: issues.id })
        .from(issues)
        .where(isIssue(personOf(c.var.auth), parentKey))
      if (!parent) throw new ApiError(400, 'invalid_request', 'parentKey: issue does not exist.')
      parentId = parent.id
    }
    const rows = await loadIssues(
      db,
      personOf(c.var.auth),
      and(
        teamId ? eq(issues.teamId, teamId) : undefined,
        projectId ? eq(issues.projectId, projectId) : undefined,
        parentId ? eq(issues.parentId, parentId) : undefined,
      ),
    )
    return c.json(rows)
  })

  .get('/:key', async (c) => c.json(await loadIssueDetail(db, c.var.auth, c.req.param('key'))))

  .post('/', jsonBody(createIssueBody), async (c) => {
    const auth = c.var.auth
    const input = c.req.valid('json')

    const { key, isNew } = await db.transaction(async (tx) => {
      const earlier = input.id ? await findCreated(tx, auth, input.id) : null
      if (earlier) return { key: earlier.key, isNew: false }

      if (input.parentKey) await lockHierarchy(tx, auth.workspace.id)
      const parent = input.parentKey ? await requireParent(tx, personOf(auth), input.parentKey, null) : null

      // Claim the next number and read the key prefix in one statement, so two
      // issues created at once can never get the same number.
      const [team] = await tx
        .update(teams)
        .set({ nextIssueNumber: sql`${teams.nextIssueNumber} + 1` })
        .where(and(eq(teams.id, input.teamId), seesTeam(personOf(auth), teams.id)))
        .returning({ key: teams.key, next: teams.nextIssueNumber })
      if (!team) throw new ApiError(400, 'invalid_request', 'teamId: team does not exist.')

      const assignee = input.assigneeId
        ? await requireMember(tx, auth.workspace.id, input.teamId, input.assigneeId)
        : null
      const chosenLabels = await requireLabels(tx, auth.workspace.id, input.labelIds ?? [])
      const status = await requireStatus(tx, auth.workspace.id, input.statusId ? { id: input.statusId } : { category: input.status ?? 'todo' })
      if (input.projectId) {
        await requireProject(tx, personOf(auth), input.projectId)
        // The project now has work in this team, so it shows under the team too.
        await linkProjectToTeam(tx, input.projectId, input.teamId)
      }

      const [issue] = await tx
        .insert(issues)
        .values({
          id: input.id,
          workspaceId: auth.workspace.id,
          teamId: input.teamId,
          key: `${team.key}-${team.next - 1}`,
          title: input.title,
          description: input.description ?? '',
          status: status.category,
          statusId: status.id,
          priority: input.priority ?? 'none',
          assigneeId: input.assigneeId ?? null,
          projectId: input.projectId ?? null,
          deadline: input.deadline ?? null,
          parentId: parent?.id ?? null,
          createdById: auth.user.id,
        })
        .returning({ id: issues.id, key: issues.key, workspaceId: issues.workspaceId, description: issues.description })

      if (chosenLabels.length > 0) {
        await tx
          .insert(issueLabels)
          .values(chosenLabels.map((label) => ({ issueId: issue.id, labelId: label.id })))
      }
      await tx.insert(issueEvents).values({ issueId: issue.id, type: 'created', actorId: auth.user.id })
      if (parent) {
        await tx
          .insert(issueEvents)
          .values({ issueId: issue.id, type: 'parent_set', actorId: auth.user.id, target: parent.key })
      }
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
      await keepUploads(tx, issue.workspaceId, issue.description)
      await announceMentions(tx, issue, { description: issue.description, assigneeId: assignee?.id }, auth.user.id)
      return { key: issue.key, isNew: true }
    })

    return c.json(await loadIssueDetail(db, auth, key), isNew ? 201 : 200)
  })

  .patch('/:key', jsonBody(updateIssueBody), async (c) => {
    const auth = c.var.auth
    const key = c.req.param('key')
    const input = c.req.valid('json')

    await db.transaction(async (tx) => {
      if (input.parentKey !== undefined) await lockHierarchy(tx, auth.workspace.id)
      // Its team can become one of the project's, so nobody can make it private meanwhile. Teams are locked before issues.
      if (input.projectId) {
        await tx.select({ id: teams.id }).from(teams).where(inArray(teams.id, tx.select({ id: issues.teamId }).from(issues).where(isIssue(personOf(auth), key)))).for('share')
      }
      // Before the issue, in the same order as when a status is deleted.
      const status = input.statusId
        ? await requireStatus(tx, auth.workspace.id, { id: input.statusId })
        : input.status && (await requireStatus(tx, auth.workspace.id, { category: input.status }))
      // Lock the row so concurrent edits record their timeline entries against the right "before".
      const [current] = await tx
        .select({
          id: issues.id,
          workspaceId: issues.workspaceId,
          teamId: issues.teamId,
          projectId: issues.projectId,
          description: issues.description,
          status: issues.status,
          statusId: issues.statusId,
          assigneeId: issues.assigneeId,
          createdById: issues.createdById,
          parentId: issues.parentId,
        })
        .from(issues)
        .where(isIssue(personOf(auth), key))
        .for('update')
      if (!current) throw notFound('Issue')
      if (input.descriptionBefore !== undefined && input.descriptionBefore !== current.description) {
        throw new ApiError(409, 'description_changed', 'Someone else has changed the description since.')
      }

      const events: (typeof issueEvents.$inferInsert)[] = []
      const record = (type: 'status_changed' | 'assigned' | 'labeled' | 'parent_set' | 'parent_removed', target: string) =>
        events.push({ issueId: current.id, type, actorId: auth.user.id, target })

      // An issue that is in the category already keeps its status, unless another one was asked for by id.
      const isMoved = status && (input.statusId ? status.id !== current.statusId : status.category !== current.status)
      if (isMoved) record('status_changed', status.name)
      if (input.assigneeId && input.assigneeId !== current.assigneeId) {
        const member = await requireMember(tx, auth.workspace.id, current.teamId, input.assigneeId)
        record('assigned', member.name)
      }
      if (input.projectId !== undefined && current.projectId && input.projectId !== current.projectId) {
        const [seen] = await tx.select({ id: projects.id }).from(projects).where(and(eq(projects.id, current.projectId), seesProject(personOf(auth))))
        if (!seen) {
          throw new ApiError(400, 'invalid_request', 'projectId: this issue is in a project you cannot see. Only someone who sees it can change that.')
        }
      }
      if (input.projectId && input.projectId !== current.projectId) {
        const project = await requireProject(tx, personOf(auth), input.projectId)
        if (project.publicSince) requireConsentToPublish(auth, input.confirmPublic)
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

      // `undefined` means the request did not touch the parent.
      let parentId: string | null | undefined
      const [before] =
        input.parentKey !== undefined && current.parentId
          ? await tx.select({ key: issues.key, isSeen: sql<boolean>`${seesTeam(personOf(auth), issues.teamId)}` }).from(issues).where(eq(issues.id, current.parentId))
          : []
      if (before && !before.isSeen) {
        throw new ApiError(400, 'invalid_request', 'parentKey: this issue is part of one in a team you cannot see. Only someone who sees it can change that.')
      }
      if (input.parentKey) {
        const parent = await requireParent(tx, personOf(auth), input.parentKey, current)
        parentId = parent.id
        if (parent.id !== current.parentId) record('parent_set', parent.key)
      } else if (input.parentKey === null) {
        parentId = null
        if (before) record('parent_removed', before.key)
      }

      const { status: _status, statusId: _statusId, labelIds: _labelIds, parentKey: _parentKey, confirmPublic: _confirmPublic, descriptionBefore: _before, ...columns } = input
      await tx
        .update(issues)
        .set({ ...columns, ...(isMoved && { status: status.category, statusId: status.id }), parentId, updatedAt: new Date() })
        .where(eq(issues.id, current.id))
      if (input.description) {
        await keepUploads(tx, current.workspaceId, input.description)
        await announceMentions(tx, current, { description: input.description, before: current.description }, auth.user.id)
      }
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
    const attachments = await db.transaction((tx) => deleteIssue(tx, personOf(c.var.auth), c.req.param('key'), { userId: c.var.auth.user.id }))
    if (!attachments) throw notFound('Issue')
    await removeFiles(attachments)
    return c.body(null, 204)
  })

  /** Says what another issue is to this one. It takes the place of what it was before. Returns the updated issue. */
  .put('/:key/relations/:other', jsonBody(relationBody), async (c) => {
    const { user } = c.var.auth
    const { key, other } = c.req.param()
    const { type } = c.req.valid('json')
    await db.transaction((tx) => setRelation(tx, personOf(c.var.auth), key, other, type, { userId: user.id }))
    return c.json(await loadIssueDetail(db, c.var.auth, key))
  })

  .delete('/:key/relations/:other', async (c) => {
    const { user } = c.var.auth
    const { key, other } = c.req.param()
    await db.transaction((tx) => setRelation(tx, personOf(c.var.auth), key, other, null, { userId: user.id }))
    return c.json(await loadIssueDetail(db, c.var.auth, key))
  })

  /** The first step of attaching a file. Answers where to PUT it, after which a comment can name its `id`, or a text show it. */
  .post('/:key/attachments', jsonBody(uploadBody), async (c) => {
    const key = c.req.param('key')
    const file = c.req.valid('json')
    const id = await startUpload(c.var.auth.workspace.id, await requireUploadTarget(c.var.auth, key), file)
    const uploadUrl = (await storage.direct?.uploadUrl(id, file.size)) ?? `/api/issues/${key}/attachments/${id}`
    return c.json({ id, uploadUrl }, 201)
  })

  .put(
    '/:key/attachments/:id',
    bodyLimit({
      maxSize: MAX_ATTACHMENT_BYTES,
      onError: () => {
        throw new ApiError(413, 'too_large', tooLarge)
      },
    }),
    async (c) => {
      const id = c.req.param('id')
      const issueId = await requireUploadTarget(c.var.auth, c.req.param('key'))
      const [upload] = uuid.safeParse(id).success
        ? await db
            .select({ size: uploads.size })
            .from(uploads)
            .where(and(eq(uploads.id, id), eq(uploads.issueId, issueId), eq(uploads.isKept, false), eq(uploads.workspaceId, c.var.auth.workspace.id)))
        : []
      if (!upload) throw notFound('Upload')
      const file = await c.req.blob()
      if (file.size !== upload.size) throw new ApiError(400, 'invalid_request', 'The file does not have the size that was announced.')
      await storage.put(id, file)
      return c.body(null, 204)
    },
  )

  /** A file of the issue. Anyone can attach anything, so only pictures and videos are ever opened in the browser. */
  .get('/:key/attachments/:id', async (c) => {
    const id = c.req.param('id')
    const attachment = await findFile(c.var.auth, c.req.param('key'), id)
    if (!attachment) throw notFound('Attachment')

    const mime = /\.mov$/i.test(attachment.name) ? 'video/quicktime' : (getMimeType(attachment.name) ?? '')
    const isMedia = /^(image\/(png|jpeg|gif|webp|avif)|video\/(mp4|webm|quicktime))$/.test(mime)
    const type = isMedia ? mime : 'application/octet-stream'
    const disposition = `${isMedia ? 'inline' : 'attachment'};filename*=UTF-8''${encodeURIComponent(attachment.name)}`
    if (storage.direct) {
      c.header('Cache-Control', 'private, no-store')
      return c.redirect(await storage.direct.downloadUrl(id, type, disposition))
    }
    // What a page shows is loaded each time it is opened. Browsers may keep that, but have to ask before they use it.
    const headers = { 'Cache-Control': isMedia ? 'private, no-cache' : 'private, no-store', ETag: `"${id}"`, 'X-Content-Type-Options': 'nosniff' }
    if (c.req.header('If-None-Match') === headers.ETag) return new Response(null, { status: 304, headers })
    const range = rangeOf(c.req.header('Range'), attachment.size)
    return new Response(await storage.get(id, range), {
      status: range ? 206 : 200,
      headers: {
        ...headers,
        'Content-Type': type,
        'Content-Disposition': disposition,
        'Content-Length': String(range ? range.end - range.start + 1 : attachment.size),
        'Accept-Ranges': 'bytes',
        ...(range && { 'Content-Range': `bytes ${range.start}-${range.end}/${attachment.size}` }),
      },
    })
  })

  /** Adds a comment, or a reply when `parentId` is given. Returns the updated issue. */
  .post('/:key/comments', jsonBody(commentBody), async (c) => {
    const auth = c.var.auth
    const key = c.req.param('key')
    const input = c.req.valid('json')

    const issue = await requireIssue(auth, key)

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

    await db.transaction(async (tx) => {
      const attachments = await claimUploads(tx, issue.id, input.attachmentIds)
      await addComment(tx, issue, { body: input.body, attachments, parent: parentComment }, { userId: auth.user.id })
    })

    return c.json(await loadIssueDetail(db, auth, key), 201)
  })
