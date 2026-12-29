import { and, desc, eq, inArray, isNotNull, sql } from 'drizzle-orm'
import { Hono } from 'hono'
import { z } from 'zod'
import { seesProject, seesTeam } from '../access.ts'
import { db } from '../db/client.ts'
import { instanceSettings, issueLabels, issueStatuses, issues, labels, projectTeams, projects, teams, users, workspaces } from '../db/schema.ts'
import { notFound } from '../http.ts'
import { pullRequestsOf } from '../pulls/links.ts'
import { LIMITS, addressOf, countAttempt } from '../rate-limit.ts'
import { loadActivity } from './issues.ts'

const MAX_ISSUES = 500

// Every published field is named in this file, so that a new column stays private until someone adds it here.
const issueColumns = {
  id: issues.id,
  key: issues.key,
  title: issues.title,
  status: issues.status,
  statusId: issueStatuses.id,
  statusName: issueStatuses.name,
  statusPosition: issueStatuses.position,
  priority: issues.priority,
  deadline: issues.deadline,
  createdAt: issues.createdAt,
  updatedAt: issues.updatedAt,
  assignee: { name: users.name },
}
const teamColumns = { id: teams.id, name: teams.name, key: teams.key, icon: teams.icon, color: teams.color }

/** Private, unknown and switched off look the same from outside. */
async function requirePublicProject(id: string) {
  const [project] = z.uuid().safeParse(id).success
    ? await db
        .select({
          id: projects.id,
          name: projects.name,
          description: projects.description,
          status: projects.status,
          targetDate: projects.targetDate,
          createdAt: projects.createdAt,
          lead: { name: users.name },
          workspaceName: workspaces.name,
        })
        .from(projects)
        .innerJoin(workspaces, eq(workspaces.id, projects.workspaceId))
        // Without a row of settings nothing is allowed.
        .innerJoin(instanceSettings, eq(instanceSettings.allowPublicProjects, true))
        .leftJoin(users, eq(users.id, projects.leadId))
        .where(and(eq(projects.id, id), isNotNull(projects.publicSince), seesProject('public')))
    : []
  if (!project) throw notFound('Project')
  return project
}

/** The issues of a project that anyone may read: none of a private team. */
const isShown = (projectId: string) => and(eq(issues.projectId, projectId), seesTeam('public', issues.teamId))

async function withLabels<T extends { id: string }>(rows: T[]) {
  const byIssue = new Map<string, { id: string; name: string }[]>(rows.map((row) => [row.id, []]))
  if (rows.length > 0) {
    const found = await db
      .select({ issueId: issueLabels.issueId, id: labels.id, name: labels.name })
      .from(issueLabels)
      .innerJoin(labels, eq(labels.id, issueLabels.labelId))
      .where(inArray(issueLabels.issueId, [...byIssue.keys()]))
      .orderBy(labels.name)
    for (const { issueId, ...label } of found) byIssue.get(issueId)!.push(label)
  }
  return rows.map(({ id, ...row }) => ({ ...row, labels: byIssue.get(id)! }))
}

type Entry = Awaited<ReturnType<typeof loadActivity>>[number]

const publicEntry = ({ id, actor, agentRunId, body, attachments, createdAt }: Omit<Entry, 'type' | 'target' | 'mergedPullRequest' | 'replies'>) => ({
  id,
  actor: actor && { name: actor.name },
  isAgent: agentRunId !== null,
  body,
  attachments: attachments.map(({ name, size }) => ({ name, size })),
  createdAt,
})

/** These name another issue, which can be outside the project, or people by their username. */
const isPrivate = ({ type }: Entry) => type === 'mentioned' || /^(parent|blocked_by|blocking|related)_/.test(type)

const publicActivity = (events: Entry[]) =>
  events
    .filter((event) => !isPrivate(event))
    .map((event) => ({
      ...publicEntry(event),
      type: event.type,
      target: event.target,
      replies: event.replies.map(publicEntry),
    }))

async function publicPullRequests(issueId: string) {
  const rows = await pullRequestsOf(db, issueId, { isPublic: true })
  return rows.map(({ id, repository, number, title, state, checksState, url }) => ({ id, repository, number, title, state, checksState, url }))
}

/** Public projects, for anyone. Nothing here knows or asks who is reading. */
export const publicRoutes = new Hono()
  .use(async (c, next) => {
    c.header('Cache-Control', 'no-store')
    c.header('X-Robots-Tag', 'noindex')
    countAttempt(c, LIMITS.publicReadPerAddress, addressOf(c))
    await next()
  })

  .get('/projects/:id', async (c) => {
    const { workspaceName, ...project } = await requirePublicProject(c.req.param('id'))
    const [[counts], ownTeams, rows] = await Promise.all([
      db
        .select({
          issueCount: sql<number>`count(*)::int`,
          doneCount: sql<number>`(count(*) filter (where ${issues.status} = 'done'))::int`,
        })
        .from(issues)
        .where(isShown(project.id)),
      db
        .select(teamColumns)
        .from(projectTeams)
        .innerJoin(teams, eq(teams.id, projectTeams.teamId))
        .where(and(eq(projectTeams.projectId, project.id), seesTeam('public', teams.id)))
        .orderBy(teams.name),
      db
        .select(issueColumns)
        .from(issues)
        .innerJoin(issueStatuses, eq(issueStatuses.id, issues.statusId))
        .leftJoin(users, eq(users.id, issues.assigneeId))
        .where(isShown(project.id))
        .orderBy(sql`${issues.status} = 'done'`, desc(issues.updatedAt))
        .limit(MAX_ISSUES),
    ])
    return c.json({
      workspace: { name: workspaceName },
      project: { ...project, ...counts, teams: ownTeams },
      issues: await withLabels(rows),
      truncated: counts.issueCount > MAX_ISSUES,
    })
  })

  .get('/projects/:id/issues/:key', async (c) => {
    const project = await requirePublicProject(c.req.param('id'))
    const [row] = await db
      .select({ ...issueColumns, description: issues.description, team: teamColumns })
      .from(issues)
      .innerJoin(issueStatuses, eq(issueStatuses.id, issues.statusId))
      .innerJoin(teams, eq(teams.id, issues.teamId))
      .leftJoin(users, eq(users.id, issues.assigneeId))
      .where(and(isShown(project.id), eq(issues.key, c.req.param('key'))))
    if (!row) throw notFound('Issue')
    const [[issue], activity, pullRequests] = await Promise.all([withLabels([row]), loadActivity(db, 'public', row.id, row.key), publicPullRequests(row.id)])
    return c.json({
      workspace: { name: project.workspaceName },
      project: { id: project.id, name: project.name },
      issue: { ...issue, activity: publicActivity(activity), pullRequests },
    })
  })

  // Otherwise these would go on to the routes that ask for a session.
  .all('*', () => {
    throw notFound('Page')
  })
