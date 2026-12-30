/**
 * The rows web apps keep of a workspace. Each kind is read once for everybody, and then shown to one viewer. A row
 * only holds what a trigger notices a change of: see docs/sync.md.
 */
import { and, desc, eq, inArray, isNotNull, notInArray, or, sql } from 'drizzle-orm'
import type { SQL } from 'drizzle-orm'
import { alias } from 'drizzle-orm/pg-core'
import { type Person, seesJoinedTeam, seesRun, seesTeam } from '../access.ts'
import type { Auth } from '../auth.ts'
import { avatarUrl } from '../avatar.ts'
import type { Database } from '../db/client.ts'
import {
  agentReviews,
  agentRunBranches,
  agentRunPushes,
  agentRunRepositories,
  agentRuns,
  integrations,
  issueEvents,
  issueLabels,
  issueRelations,
  issueStatuses,
  issues,
  labels,
  notifications,
  projectTeams,
  projects,
  pullRequestEvents,
  pullRequestIssues,
  pullRequests,
  repositories,
  teamMembers,
  teams,
  userPreferences,
  users,
  workspaceMembers,
} from '../db/schema.ts'
import type { RelationType } from '../issue-changes.ts'

/** Raise this when rows change their shape or `show` leaves out more or less, so that copies are read anew. The web app has the same number. */
export const SYNC_SCHEMA = 4

export type { Person }

/** Someone with everything that decides what they may see. Only `readViewers` makes one. */
export interface Viewer extends Person {
  role: Auth['role']
  /** The teams they see. */
  teamIds: ReadonlySet<string>
  /** The same ones as they are in the keys of issues. */
  teamKeys: ReadonlySet<string>
}

/** The same as `seesRun`, for a row that has been read. */
export const showsRun = ({ issueKey }: { issueKey: string }, { role, teamKeys }: Viewer) =>
  role !== 'guest' && (issueKey.startsWith('#') || teamKeys.has(issueKey.split('-')[0]))

export type Reader = Pick<Database, 'select' | 'selectDistinct'>

const parents = alias(issues, 'parents')

/** Finished pull requests that are kept besides the open ones. */
const FINISHED_PULLS = 500
const INBOX = 1000
const EXCERPT = 300

/** Null: no condition, which reads all of them. */
type Ids = string[] | null

/** Adds what someone else than the viewer must not see to a row, so that it is left out when it is shown. */
interface Loaded {
  id: string
}

interface Kind<T extends Loaded> {
  load: (database: Reader, workspaceId: string, ids: Ids) => Promise<T[]>
  /** What to read for a new copy, if that is not everything. */
  first?: (database: Reader, viewer: Viewer) => Promise<string[]>
  /** Null if it is not for them. It then leaves their copy, if it was there. */
  show: (loaded: T, viewer: Viewer) => object | null
}

const kind = <T extends Loaded>(one: Kind<T>) => one as unknown as Kind<Loaded>

/** A list of ids from another table. */
const idsFrom = (query: SQL) => sql<string[]>`coalesce((${query}), '[]'::json)`

const team = kind({
  load: (database, workspaceId, ids) =>
    database
      .select({
        id: teams.id,
        name: teams.name,
        key: teams.key,
        icon: teams.icon,
        color: teams.color,
        closeOnMerge: teams.closeOnMerge,
        isPrivate: teams.isPrivate,
        nextIssueNumber: teams.nextIssueNumber,
        createdAt: teams.createdAt,
        memberIds: idsFrom(sql`select json_agg(${teamMembers.userId} order by ${teamMembers.userId}) from ${teamMembers} where ${teamMembers.teamId} = ${teams.id}`),
      })
      .from(teams)
      .where(and(eq(teams.workspaceId, workspaceId), ids ? inArray(teams.id, ids) : undefined)),
  show: (row, { userId, teamIds }) => (teamIds.has(row.id) ? { ...row, joined: row.memberIds.includes(userId) } : null),
})

const status = kind({
  load: (database, workspaceId, ids) =>
    database
      .select({ id: issueStatuses.id, name: issueStatuses.name, category: issueStatuses.category, position: issueStatuses.position })
      .from(issueStatuses)
      .where(and(eq(issueStatuses.workspaceId, workspaceId), ids ? inArray(issueStatuses.id, ids) : undefined)),
  show: (row) => row,
})

const label = kind({
  load: (database, workspaceId, ids) =>
    database
      .select({ id: labels.id, name: labels.name })
      .from(labels)
      .where(and(eq(labels.workspaceId, workspaceId), ids ? inArray(labels.id, ids) : undefined)),
  show: (row) => row,
})

const member = kind({
  load: (database, workspaceId, ids) =>
    database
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
      .where(and(eq(workspaceMembers.workspaceId, workspaceId), ids ? inArray(users.id, ids) : undefined)),
  /** Guests only learn the names of the others. */
  show: ({ avatarUpdatedAt, email, ...row }, { userId, role }) => ({
    ...row,
    email: role === 'guest' && row.id !== userId ? null : email,
    avatarUrl: avatarUrl(row.id, avatarUpdatedAt),
  }),
})

const project = kind({
  load: (database, workspaceId, ids) =>
    database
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
        teamIds: idsFrom(sql`select json_agg(${projectTeams.teamId} order by ${projectTeams.teamId}) from ${projectTeams} where ${projectTeams.projectId} = ${projects.id}`),
      })
      .from(projects)
      .leftJoin(users, eq(users.id, projects.leadId))
      .where(and(eq(projects.workspaceId, workspaceId), ids ? inArray(projects.id, ids) : undefined)),
  /** The same as `seesProject`. */
  show({ leadId, leadName, ...row }, { role, teamIds }) {
    const seen = row.teamIds.filter((id) => teamIds.has(id))
    if (seen.length === 0 && (row.teamIds.length > 0 || role === 'guest')) return null
    return { ...row, teamIds: seen, lead: leadId && leadName ? { id: leadId, name: leadName } : null }
  },
})

const issue = kind({
  load: (database, workspaceId, ids) =>
    database
      .select({
        id: issues.id,
        key: issues.key,
        teamId: issues.teamId,
        title: issues.title,
        status: issues.status,
        statusId: issues.statusId,
        priority: issues.priority,
        assigneeId: issues.assigneeId,
        projectId: issues.projectId,
        parentId: issues.parentId,
        // Neither the parent of an issue nor the team of one can change without a change of this row.
        parentTeamId: parents.teamId,
        deadline: issues.deadline,
        createdAt: issues.createdAt,
        updatedAt: issues.updatedAt,
        labelIds: idsFrom(sql`select json_agg(${issueLabels.labelId} order by ${issueLabels.labelId}) from ${issueLabels} where ${issueLabels.issueId} = ${issues.id}`),
        // Nor can the team of an issue it has a relation with.
        related: sql<{ id: string; teamId: string; type: RelationType }[]>`coalesce((
          select json_agg(json_build_object('id', other.id, 'teamId', other.team_id, 'type', case
              when ${issueRelations.type} = 'related' then 'related' when ${issueRelations.issueId} = ${issues.id} then 'blocking' else 'blocked_by' end) order by other.id)
            from ${issueRelations} join issues other on other.id = case when ${issueRelations.issueId} = ${issues.id} then ${issueRelations.otherId} else ${issueRelations.issueId} end
            where ${issueRelations.issueId} = ${issues.id} or ${issueRelations.otherId} = ${issues.id}), '[]'::json)`,
      })
      .from(issues)
      .leftJoin(parents, eq(parents.id, issues.parentId))
      .where(and(eq(issues.workspaceId, workspaceId), ids ? inArray(issues.id, ids) : undefined)),
  show({ parentTeamId, related, ...row }, { teamIds }) {
    if (!teamIds.has(row.teamId)) return null
    const seen = (type: RelationType) => related.filter((one) => one.type === type && teamIds.has(one.teamId)).map(({ id }) => id)
    return {
      ...row,
      parentId: parentTeamId && teamIds.has(parentTeamId) ? row.parentId : null,
      blockedByIds: seen('blocked_by'),
      blockingIds: seen('blocking'),
      relatedIds: seen('related'),
    }
  },
})

const repository = kind({
  load: (database, workspaceId, ids) =>
    database
      .select({
        id: repositories.id,
        name: repositories.name,
        url: repositories.url,
        private: repositories.private,
        defaultBranch: repositories.defaultBranch,
        connectionId: repositories.connectionId,
        integration: { id: integrations.id, name: integrations.name, provider: integrations.provider },
        isRead: sql<boolean>`${repositories.syncedAt} is not null`,
        error: repositories.error,
      })
      .from(repositories)
      .innerJoin(integrations, eq(integrations.id, repositories.integrationId))
      .where(and(eq(repositories.workspaceId, workspaceId), ids ? inArray(repositories.id, ids) : undefined)),
  /** What is wrong is for those who can do something about it. */
  show: ({ error, ...row }, { role }) =>
    role === 'guest' ? null : { ...row, error: role === 'owner' ? error : error && 'Sprout could not read this repository.' },
})

const pull = kind({
  load: (database, workspaceId, ids) =>
    database
      .select({
        id: pullRequests.id,
        repositoryId: pullRequests.repositoryId,
        number: pullRequests.number,
        title: pullRequests.title,
        url: pullRequests.url,
        state: pullRequests.state,
        authorId: pullRequests.authorId,
        authorName: pullRequests.authorName,
        reviewers: pullRequests.reviewers,
        additions: pullRequests.additions,
        deletions: pullRequests.deletions,
        coreAdditions: pullRequests.coreAdditions,
        coreDeletions: pullRequests.coreDeletions,
        reviewState: pullRequests.reviewState,
        checksState: pullRequests.checksState,
        autoMerge: pullRequests.autoMerge,
        labels: pullRequests.labels,
        openedAt: pullRequests.openedAt,
        updatedAt: pullRequests.hostUpdatedAt,
        linked: sql<{ id: string; teamId: string }[]>`coalesce((select json_agg(json_build_object('id', ${issues.id}, 'teamId', ${issues.teamId}) order by ${issues.id}) from ${pullRequestIssues} join ${issues} on ${issues.id} = ${pullRequestIssues.issueId} where ${pullRequestIssues.pullRequestId} = ${pullRequests.id} and not ${pullRequestIssues.removed}), '[]'::json)`,
      })
      .from(pullRequests)
      .innerJoin(repositories, eq(repositories.id, pullRequests.repositoryId))
      .where(and(eq(repositories.workspaceId, workspaceId), ids ? inArray(pullRequests.id, ids) : undefined)),
  async first(database, { userId, workspaceId, role }) {
    if (role === 'guest') return []
    const inWorkspace = eq(repositories.workspaceId, workspaceId)
    const isFinished = inArray(pullRequests.state, ['merged', 'closed'])
    const mine = and(eq(notifications.userId, userId), eq(notifications.workspaceId, workspaceId))
    const [open, finished, inInbox, ofRuns] = await inTurn([
      () =>
        database
          .select({ id: pullRequests.id })
          .from(pullRequests)
          .innerJoin(repositories, eq(repositories.id, pullRequests.repositoryId))
          .where(and(inWorkspace, notInArray(pullRequests.state, ['merged', 'closed']))),
      () =>
        database
          .select({ id: pullRequests.id })
          .from(pullRequests)
          .innerJoin(repositories, eq(repositories.id, pullRequests.repositoryId))
          .where(and(inWorkspace, isFinished))
          .orderBy(desc(pullRequests.hostUpdatedAt), desc(pullRequests.id))
          .limit(FINISHED_PULLS),
      () =>
        database
          .selectDistinct({ id: pullRequestEvents.pullRequestId })
          .from(notifications)
          .innerJoin(pullRequestEvents, eq(pullRequestEvents.id, notifications.pullRequestEventId))
          .where(mine),
      () =>
        database
          .selectDistinct({ id: pullRequests.id })
          .from(notifications)
          .innerJoin(agentRunRepositories, eq(agentRunRepositories.runId, notifications.agentRunId))
          .leftJoin(agentRunBranches, eq(agentRunBranches.runRepositoryId, agentRunRepositories.id))
          .leftJoin(agentReviews, eq(agentReviews.runId, agentRunRepositories.runId))
          .innerJoin(
            pullRequests,
            and(
              eq(pullRequests.repositoryId, agentRunRepositories.repositoryId),
              or(eq(pullRequests.number, agentRunBranches.pullRequestNumber), eq(pullRequests.number, agentReviews.number)),
            ),
          )
          .where(mine),
    ])
    return [...new Set([...open, ...finished, ...inInbox, ...ofRuns].map(({ id }) => id))]
  },
  show({ authorId, authorName, linked, ...row }, { role, teamIds }) {
    if (role === 'guest') return null
    const issueIds = linked.filter(({ teamId }) => teamIds.has(teamId)).map(({ id }) => id)
    return { ...row, issueIds, author: authorId && authorName ? { id: authorId, name: authorName } : null }
  },
})

const notification = kind({
  async load(database, workspaceId, ids) {
    const rows = await database
      .select({
        id: notifications.id,
        userId: notifications.userId,
        type: notifications.type,
        read: sql<boolean>`${notifications.readAt} is not null`,
        createdAt: notifications.createdAt,
        issueId: notifications.issueId,
        teamId: issues.teamId,
        eventId: notifications.eventId,
        actorId: issueEvents.actorId,
        actorName: users.name,
        agentRunId: issueEvents.agentRunId,
        isReply: sql<boolean>`${issueEvents.parentId} is not null`,
        target: issueEvents.target,
        excerpt: sql<string | null>`left(${issueEvents.body}, ${EXCERPT})`,
        pullRequestId: pullRequestEvents.pullRequestId,
        pullEvent: pullRequestEvents.type,
        pullActor: pullRequestEvents.actorName,
        runId: notifications.agentRunId,
      })
      .from(notifications)
      .leftJoin(issues, eq(issues.id, notifications.issueId))
      .leftJoin(issueEvents, eq(issueEvents.id, notifications.eventId))
      .leftJoin(users, eq(users.id, issueEvents.actorId))
      .leftJoin(pullRequestEvents, eq(pullRequestEvents.id, notifications.pullRequestEventId))
      .where(and(eq(notifications.workspaceId, workspaceId), ids ? inArray(notifications.id, ids) : undefined))
    const runs = await readRuns(database, rows.flatMap(({ runId }) => runId ?? []))
    return rows.map((row) => ({ ...row, run: row.runId ? runs.get(row.runId) : undefined }))
  },
  async first(database, viewer) {
    const { userId, workspaceId, role } = viewer
    const isShown = or(
      seesTeam(viewer, issues.teamId),
      role === 'guest' ? undefined : or(isNotNull(notifications.pullRequestEventId), seesRun(viewer, agentRuns.issueKey)),
    )
    const rows = await database
      .select({ id: notifications.id })
      .from(notifications)
      .leftJoin(issues, eq(issues.id, notifications.issueId))
      .leftJoin(agentRuns, eq(agentRuns.id, notifications.agentRunId))
      .where(and(eq(notifications.userId, userId), eq(notifications.workspaceId, workspaceId), isShown))
      .orderBy(desc(notifications.createdAt), desc(notifications.id))
      .limit(INBOX)
    return rows.map(({ id }) => id)
  },
  show({ id, userId, type, read, createdAt, run, ...row }, viewer) {
    if (userId !== viewer.userId) return null
    const common = { id, type, read, createdAt }
    if (type === 'pull_request') {
      if (viewer.role === 'guest') return null
      return { ...common, event: row.pullEvent, actor: row.pullActor === null ? null : { id: null, name: row.pullActor }, pullRequestId: row.pullRequestId }
    }
    if (type === 'agent') {
      if (!run || !showsRun(run, viewer)) return null
      const { needs, issueId, ...about } = run
      const event = needs || run.hasUnclearPush ? 'needs_you' : run.state === 'done' ? 'finished' : 'failed'
      return { ...common, event, issueId, run: about }
    }
    if (!row.teamId || !viewer.teamIds.has(row.teamId)) return null
    const { issueId, eventId, actorId, actorName, agentRunId, isReply, target, excerpt } = row
    return { ...common, issueId, eventId, actor: actorId && actorName ? { id: actorId, name: actorName } : null, agentRunId, isReply, target, excerpt }
  },
})

const preferences = kind({
  load: (database, workspaceId, ids) =>
    database
      .select({ id: userPreferences.userId, theme: userPreferences.theme, importedTheme: userPreferences.importedTheme })
      .from(userPreferences)
      .innerJoin(workspaceMembers, eq(workspaceMembers.userId, userPreferences.userId))
      .where(and(eq(workspaceMembers.workspaceId, workspaceId), ids ? inArray(userPreferences.userId, ids) : undefined)),
  first: async (_database, { userId }) => [userId],
  show: (row, { userId }) => (row.id === userId ? row : null),
})

/** What the inbox says about runs that have ended. Nothing of their logs, which takes access to the repositories. */
async function readRuns(database: Reader, ids: string[]) {
  if (ids.length === 0) return new Map<string, never>()
  const rows = await database
    .select({
      id: agentRuns.id,
      kind: agentRuns.kind,
      issueKey: agentRuns.issueKey,
      issueId: agentRuns.issueId,
      state: agentRuns.state,
      needs: agentRuns.needs,
      endReason: agentRuns.endReason,
      startedAt: agentRuns.startedAt,
      endedAt: agentRuns.endedAt,
      follows: agentRuns.followsPullNumber,
      hasUnclearPush: sql<boolean>`exists (select 1 from ${agentRunPushes} where ${agentRunPushes.runId} = ${agentRuns.id} and ${agentRunPushes.result} = 'unknown')`,
      verdict: sql<string | null>`case when ${agentReviews.posting} = 'done' then ${agentReviews.verdict} end`,
      reviewed: agentReviews.number,
    })
    .from(agentRuns)
    .leftJoin(agentReviews, eq(agentReviews.runId, agentRuns.id))
    .where(inArray(agentRuns.id, ids))
  const opened = await database
    .select({ runId: agentRunRepositories.runId, repositoryId: agentRunRepositories.repositoryId, number: agentRunBranches.pullRequestNumber })
    .from(agentRunRepositories)
    .leftJoin(agentRunBranches, eq(agentRunBranches.runRepositoryId, agentRunRepositories.id))
    .where(and(inArray(agentRunRepositories.runId, ids), isNotNull(agentRunRepositories.repositoryId)))
    .orderBy(agentRunRepositories.createdAt, agentRunRepositories.id, agentRunBranches.createdAt, agentRunBranches.id)
  return new Map(
    rows.map(({ reviewed, ...run }) => {
      const own = opened.flatMap(({ runId, repositoryId, number }) => (runId === run.id && repositoryId ? [{ repositoryId, number: number ?? reviewed }] : []))
      return [
        run.id,
        {
          ...run,
          repositoryIds: [...new Set(own.map(({ repositoryId }) => repositoryId))],
          pulls: own.filter((one): one is { repositoryId: string; number: number } => one.number !== null),
        },
      ]
    }),
  )
}

/**
 * What people are in a workspace. Has to be read in the same snapshot as the rows they are shown. Whatever is added
 * here needs a trigger that touches `access` for everyone it changes.
 */
export async function readViewers(database: Reader, workspaceId: string, userIds: string[]) {
  const found = await database
    .select({ userId: workspaceMembers.userId, role: workspaceMembers.role })
    .from(workspaceMembers)
    .where(and(eq(workspaceMembers.workspaceId, workspaceId), inArray(workspaceMembers.userId, userIds)))
  const seen = await database
    .select({ userId: workspaceMembers.userId, id: teams.id, key: teams.key })
    .from(workspaceMembers)
    .innerJoin(teams, eq(teams.workspaceId, workspaceMembers.workspaceId))
    .where(and(eq(workspaceMembers.workspaceId, workspaceId), inArray(workspaceMembers.userId, userIds), seesJoinedTeam))
  return new Map(
    found.map(({ userId, role }): [string, Viewer] => {
      const own = seen.filter((team) => team.userId === userId)
      return [userId, { userId, workspaceId, role, teamIds: new Set(own.map(({ id }) => id)), teamKeys: new Set(own.map(({ key }) => key)) }]
    }),
  )
}

/** Null if they are not in the workspace. */
export const readViewer = async (database: Reader, { userId, workspaceId }: Person) => (await readViewers(database, workspaceId, [userId])).get(userId) ?? null

/** A transaction has one connection, so its queries wait for each other anyway. */
export async function inTurn<T extends readonly (() => PromiseLike<unknown>)[] | []>(reads: T) {
  const answers: unknown[] = []
  for (const read of reads) answers.push(await read())
  return answers as { -readonly [K in keyof T]: Awaited<ReturnType<T[K]>> }
}

/** Entities with rows, in the order they are read. */
export const KINDS = { team, status, label, member, project, issue, repository, pull, notification, preferences }
export type Entity = keyof typeof KINDS
export const ENTITIES = Object.keys(KINDS) as Entity[]
