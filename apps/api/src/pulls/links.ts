/** Which issues a pull request is about, from the keys it mentions and from what people link by hand. */
import { and, asc, eq, inArray, notInArray } from 'drizzle-orm'
import { type Database, db } from '../db/client.ts'
import { issues, pullRequestIssues, pullRequests, repositories } from '../db/schema.ts'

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

/** The pull requests an issue is linked to, newest first. */
export async function pullRequestsOf(database: Pick<Database, 'select'>, issueId: string) {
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
    .where(and(eq(pullRequestIssues.issueId, issueId), eq(pullRequestIssues.removed, false)))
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
