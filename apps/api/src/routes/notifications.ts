import { and, asc, desc, eq, inArray, isNotNull, isNull, or, sql } from 'drizzle-orm'
import { Hono } from 'hono'
import { z } from 'zod'
import type { AppEnv, Auth } from '../auth.ts'
import { db } from '../db/client.ts'
import {
  agentReviews,
  agentRunBranches,
  agentRunPushes,
  agentRunRepositories,
  agentRuns,
  issueEvents,
  issues,
  notifications,
  pullRequestEvents,
  pullRequests,
  releases,
  repositories,
  users,
} from '../db/schema.ts'
import { ApiError, jsonBody, notFound } from '../http.ts'

const readBody = z.object({ read: z.boolean() })

/** Notifications are always scoped to the signed-in user in their current workspace. */
const mine = (auth: Auth) =>
  and(eq(notifications.userId, auth.user.id), eq(notifications.workspaceId, auth.workspace.id))

const INBOX_LIMIT = 200

/** Entries about pull requests. Who caused one is an account at the host, which may not be anyone here. */
async function aboutPullRequests(auth: Auth) {
  const rows = await db
    .select({
      id: notifications.id,
      type: notifications.type,
      read: sql<boolean>`${notifications.readAt} is not null`,
      createdAt: notifications.createdAt,
      event: pullRequestEvents.type,
      actorName: pullRequestEvents.actorName,
      pullRequest: {
        id: pullRequests.id,
        number: pullRequests.number,
        title: pullRequests.title,
        state: pullRequests.state,
        repository: repositories.name,
      },
    })
    .from(notifications)
    .innerJoin(pullRequestEvents, eq(pullRequestEvents.id, notifications.pullRequestEventId))
    .innerJoin(pullRequests, eq(pullRequests.id, pullRequestEvents.pullRequestId))
    .innerJoin(repositories, eq(repositories.id, pullRequests.repositoryId))
    .where(mine(auth))
    .orderBy(desc(notifications.createdAt), desc(notifications.id))
    .limit(INBOX_LIMIT)
  return rows.map(({ actorName, ...row }) => ({ ...row, actor: actorName === null ? null : { id: null, name: actorName } }))
}

/**
 * Entries about runs that have ended, which only their starters get. Nothing of the log is in them:
 * reading that takes access to the repository at that moment.
 */
async function aboutRuns(auth: Auth) {
  const rows = await db
    .select({
      id: notifications.id,
      type: notifications.type,
      read: sql<boolean>`${notifications.readAt} is not null`,
      createdAt: notifications.createdAt,
      run: {
        id: agentRuns.id,
        state: agentRuns.state,
        needs: agentRuns.needs,
        endReason: agentRuns.endReason,
        hasUnclearPush: sql<boolean>`exists (select 1 from ${agentRunPushes} where ${agentRunPushes.runId} = ${agentRuns.id} and ${agentRunPushes.result} = 'unknown')`,
        startedAt: agentRuns.startedAt,
        endedAt: agentRuns.endedAt,
        kind: agentRuns.kind,
        issueKey: agentRuns.issueKey,
        /** Of a review that was posted. */
        verdict: sql<string | null>`case when ${agentReviews.posting} = 'done' then ${agentReviews.verdict} end`,
        /** The number of the pull request it went on with, or null if it began anew. */
        follows: agentRuns.followsPullNumber,
      },
      issue: { key: issues.key, title: issues.title, status: issues.status },
    })
    .from(notifications)
    .innerJoin(agentRuns, eq(agentRuns.id, notifications.agentRunId))
    .leftJoin(issues, eq(issues.id, agentRuns.issueId))
    .leftJoin(agentReviews, eq(agentReviews.runId, agentRuns.id))
    .where(mine(auth))
    .orderBy(desc(notifications.createdAt), desc(notifications.id))
    .limit(INBOX_LIMIT)
  if (rows.length === 0) return []
  const opened = await db
    .select({ runId: agentRunRepositories.runId, repository: repositories.name, pullId: pullRequests.id, pullNumber: pullRequests.number })
    .from(agentRunRepositories)
    .innerJoin(repositories, eq(repositories.id, agentRunRepositories.repositoryId))
    .leftJoin(agentRunBranches, eq(agentRunBranches.runRepositoryId, agentRunRepositories.id))
    .leftJoin(agentReviews, eq(agentReviews.runId, agentRunRepositories.runId))
    // The one it opened, or the one it reviewed.
    .leftJoin(pullRequests, and(eq(pullRequests.repositoryId, repositories.id), or(eq(pullRequests.number, agentRunBranches.pullRequestNumber), eq(pullRequests.number, agentReviews.number))))
    .where(inArray(agentRunRepositories.runId, rows.map(({ run }) => run.id)))
    .orderBy(asc(agentRunRepositories.createdAt), asc(agentRunBranches.createdAt), asc(agentRunBranches.id))
  return rows.map(({ run: { needs, ...run }, ...row }) => {
    const about = opened.filter(({ runId }) => runId === run.id)
    const names = [...new Set(about.map(({ repository }) => repository))]
    const pull = about.find(({ pullId, pullNumber }) => pullId !== null && (run.follows === null || pullNumber === run.follows))
    return {
      ...row,
      event: needs || run.hasUnclearPush ? ('needs_you' as const) : run.state === 'done' ? ('finished' as const) : ('failed' as const),
      run: { ...run, repository: names.length > 0 ? names.join(', ') : null, pullRequest: pull ? { id: pull.pullId, number: pull.pullNumber } : null },
    }
  })
}

/** Entries about new releases of Sprout, which only administrators get. */
const aboutReleases = (auth: Auth) =>
  db
    .select({
      id: notifications.id,
      type: notifications.type,
      read: sql<boolean>`${notifications.readAt} is not null`,
      createdAt: notifications.createdAt,
      release: { version: releases.version, url: releases.url },
    })
    .from(notifications)
    .innerJoin(releases, eq(releases.id, notifications.releaseId))
    .where(mine(auth))
    .orderBy(desc(notifications.createdAt), desc(notifications.id))
    .limit(INBOX_LIMIT)

export const notificationRoutes = new Hono<AppEnv>()
  /**
   * The inbox, newest first. Each entry carries enough of its issue to show in a list. Those about
   * pull requests, agents' runs and releases of Sprout are shaped differently, so they are only included for
   * clients that say they expect them: `include=pull_requests,agents,releases`.
   */
  .get('/', async (c) => {
    const rows = await db
      .select({
        id: notifications.id,
        type: notifications.type,
        read: sql<boolean>`${notifications.readAt} is not null`,
        createdAt: notifications.createdAt,
        /** The entry in the issue's activity that it is about. */
        eventId: issueEvents.id,
        actorId: issueEvents.actorId,
        actorName: users.name,
        /** Set if an agent did it for the actor. */
        agentRunId: issueEvents.agentRunId,
        /** True when the event is a reply to a comment rather than a new comment. */
        isReply: sql<boolean>`${issueEvents.parentId} is not null`,
        target: issueEvents.target,
        issue: { key: issues.key, title: issues.title, status: issues.status },
      })
      .from(notifications)
      .innerJoin(issues, eq(issues.id, notifications.issueId))
      .innerJoin(issueEvents, eq(issueEvents.id, notifications.eventId))
      .leftJoin(users, eq(users.id, issueEvents.actorId))
      .where(mine(c.var.auth))
      .orderBy(desc(notifications.createdAt), desc(notifications.id))
      .limit(INBOX_LIMIT)

    const aboutIssues = rows.map(({ actorId, actorName, ...row }) => ({
      ...row,
      actor: actorId && actorName ? { id: actorId, name: actorName } : null,
    }))
    const include = c.req.query('include')?.split(',') ?? []
    const all = [
      ...aboutIssues,
      ...(include.includes('pull_requests') ? await aboutPullRequests(c.var.auth) : []),
      ...(include.includes('agents') ? await aboutRuns(c.var.auth) : []),
      ...(include.includes('releases') ? await aboutReleases(c.var.auth) : []),
    ]
    return c.json(all.sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime()).slice(0, INBOX_LIMIT))
  })

  .post('/read-all', async (c) => {
    await db
      .update(notifications)
      .set({ readAt: new Date() })
      .where(and(mine(c.var.auth), isNull(notifications.readAt)))
    return c.body(null, 204)
  })

  .patch('/:id', jsonBody(readBody), async (c) => {
    const updated = await db
      .update(notifications)
      .set({ readAt: c.req.valid('json').read ? new Date() : null })
      .where(and(mine(c.var.auth), eq(notifications.id, c.req.param('id'))))
      .returning({ id: notifications.id })
    if (updated.length === 0) throw notFound('Notification')
    return c.body(null, 204)
  })

  /** Deletes every notification (`?scope=all`) or only the read ones (`?scope=read`). */
  .delete('/', async (c) => {
    const scope = c.req.query('scope')
    if (scope !== 'all' && scope !== 'read') {
      throw new ApiError(400, 'invalid_request', 'scope: must be "all" or "read".')
    }
    await db
      .delete(notifications)
      .where(and(mine(c.var.auth), scope === 'read' ? isNotNull(notifications.readAt) : undefined))
    return c.body(null, 204)
  })

  .delete('/:id', async (c) => {
    const removed = await db
      .delete(notifications)
      .where(and(mine(c.var.auth), eq(notifications.id, c.req.param('id'))))
      .returning({ id: notifications.id })
    if (removed.length === 0) throw notFound('Notification')
    return c.body(null, 204)
  })
