/** Which issues a pull request is about, from the keys it mentions and from what people link by hand. */
import { and, asc, eq, exists, inArray, isNotNull, notInArray, or, sql } from 'drizzle-orm'
import { type Database, db } from '../db/client.ts'
import { connections, issues, pullRequestIssues, pullRequests, repositories, workspaceMembers } from '../db/schema.ts'

/** More than this is a list of issues rather than a pull request about them. */
const MAX_KEYS = 50

/**
 * Finds issue keys. In a title or branch name any case will do (`zeph/eng-142-fix`). In a
 * description only capitals count, and not inside code, where things like `utf-8` abound.
 */
export function mentionedKeys({ title, sourceBranch, description }: { title: string; sourceBranch: string; description: string }) {
  const prose = description
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/^( {0,3})(```+|~~~+)[\s\S]*?(^\1?\2|$(?![\s\S]))/gm, ' ')
    .replace(/(`+)[\s\S]*?\1/g, ' ')
  const keys = [
    ...`${title}\n${sourceBranch}`.matchAll(/(?<![A-Za-z0-9])[A-Za-z0-9]{2,10}-[1-9]\d{0,8}(?![A-Za-z0-9])/g),
    ...prose.matchAll(/(?<![A-Za-z0-9])[A-Z0-9]{2,10}-[1-9]\d{0,8}(?![A-Za-z0-9])/g),
  ].map(([key]) => key.toUpperCase())
  return [...new Set(keys)].slice(0, MAX_KEYS)
}

type Links = Pick<Database, 'select' | 'insert' | 'delete'>

/** Brings the links in line with what is mentioned now. Links made or removed by hand stay as they are. */
export async function updateLinks(tx: Links, workspaceId: string, pullRequestId: string, keys: string[]) {
  const found = keys.length
    ? await tx
        .select({ id: issues.id })
        .from(issues)
        .where(and(eq(issues.workspaceId, workspaceId), inArray(issues.key, keys)))
    : []
  const ids = found.map(({ id }) => id)
  await tx
    .delete(pullRequestIssues)
    .where(
      and(
        eq(pullRequestIssues.pullRequestId, pullRequestId),
        eq(pullRequestIssues.source, 'mentioned'),
        eq(pullRequestIssues.removed, false),
        ids.length > 0 ? notInArray(pullRequestIssues.issueId, ids) : undefined,
      ),
    )
  if (ids.length > 0) {
    await tx
      .insert(pullRequestIssues)
      .values(ids.map((issueId) => ({ pullRequestId, issueId, source: 'mentioned' })))
      .onConflictDoNothing()
  }
}

/** The issues each of these pull requests is about. */
export async function issuesOf(database: Pick<Database, 'select'>, pullRequestIds: string[]) {
  if (pullRequestIds.length === 0) return []
  return database
    .select({
      pullRequestId: pullRequestIssues.pullRequestId,
      key: issues.key,
      title: issues.title,
      status: issues.status,
    })
    .from(pullRequestIssues)
    .innerJoin(issues, eq(issues.id, pullRequestIssues.issueId))
    .where(and(inArray(pullRequestIssues.pullRequestId, pullRequestIds), eq(pullRequestIssues.removed, false)))
    .orderBy(asc(issues.key))
}

/** Whether the author's account at the host is connected to the workspace, by one of its members or for all of it. */
const isByTheWorkspace = (database: Pick<Database, 'select'>) =>
  exists(
    database
      .select({ one: sql`1` })
      .from(connections)
      .leftJoin(
        workspaceMembers,
        and(eq(workspaceMembers.userId, connections.userId), eq(workspaceMembers.workspaceId, repositories.workspaceId)),
      )
      .where(
        and(
          eq(connections.integrationId, repositories.integrationId),
          eq(connections.accountId, pullRequests.authorId),
          or(eq(connections.workspaceId, repositories.workspaceId), isNotNull(workspaceMembers.userId)),
        ),
      ),
  )

/**
 * The pull requests an issue is linked to, newest first. `isPublic`: only those that anyone may see. Anyone can
 * open one that mentions an issue, so it also has to be the workspace's own, merged, or linked by hand.
 */
export async function pullRequestsOf(database: Pick<Database, 'select'>, issueId: string, { isPublic = false } = {}) {
  const rows = await database
    .select({
      id: pullRequests.id,
      number: pullRequests.number,
      title: pullRequests.title,
      state: pullRequests.state,
      url: pullRequests.url,
      repository: repositories.name,
      reviewState: pullRequests.reviewState,
      checksState: pullRequests.checksState,
      openedAt: pullRequests.openedAt,
    })
    .from(pullRequestIssues)
    .innerJoin(pullRequests, eq(pullRequests.id, pullRequestIssues.pullRequestId))
    .innerJoin(repositories, eq(repositories.id, pullRequests.repositoryId))
    .where(
      and(
        eq(pullRequestIssues.issueId, issueId),
        eq(pullRequestIssues.removed, false),
        isPublic
          ? and(
              eq(repositories.private, false),
              or(eq(pullRequestIssues.source, 'manual'), eq(pullRequests.state, 'merged'), isByTheWorkspace(database)),
            )
          : undefined,
      ),
    )
    .orderBy(asc(pullRequests.openedAt))
  return rows.map(({ openedAt: _openedAt, ...row }) => row).reverse()
}

export async function linkIssue(pullRequestId: string, issueId: string) {
  await db
    .insert(pullRequestIssues)
    .values({ pullRequestId, issueId, source: 'manual' })
    .onConflictDoUpdate({
      target: [pullRequestIssues.pullRequestId, pullRequestIssues.issueId],
      set: { source: 'manual', removed: false },
    })
}

/** Kept as removed, so that the next mention does not bring it back. */
export async function unlinkIssue(pullRequestId: string, issueId: string) {
  const [row] = await db
    .update(pullRequestIssues)
    .set({ removed: true })
    .where(and(eq(pullRequestIssues.pullRequestId, pullRequestId), eq(pullRequestIssues.issueId, issueId), eq(pullRequestIssues.removed, false)))
    .returning({ issueId: pullRequestIssues.issueId })
  return row !== undefined
}
