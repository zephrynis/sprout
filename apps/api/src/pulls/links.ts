/** Which issues a pull request is about, from the keys it mentions and from what people link by hand. */
import { and, asc, eq, exists, inArray, isNotNull, ne, not, notInArray, or, sql } from 'drizzle-orm'
import { alias } from 'drizzle-orm/pg-core'
import { type Person, seesTeam } from '../access.ts'
import { type Database, db } from '../db/client.ts'
import { connections, issues, pullRequestIssues, pullRequests, repositories, teams, workspaceMembers } from '../db/schema.ts'

/** More than this is a list of issues rather than a pull request about them. */
const MAX_KEYS = 50

/**
 * Finds issue keys. In a title or branch name any case will do (`zeph/eng-142-fix`). In a
 * description only capitals count, and not inside code, where things like `utf-8` abound.
 */
export function mentionedKeys({ title, sourceBranch, description }: { title: string; sourceBranch: string; description: string }) {
  const keys = [
    ...`${title}\n${sourceBranch}`.matchAll(/(?<![A-Za-z0-9])[A-Za-z0-9]{2,10}-[1-9]\d{0,8}(?![A-Za-z0-9])/g),
    ...proseOf(description).matchAll(PROSE_KEY),
  ].map(([key]) => key.toUpperCase())
  return [...new Set(keys)].slice(0, MAX_KEYS)
}

const PROSE_KEY = /(?<![A-Za-z0-9])[A-Z0-9]{2,10}-[1-9]\d{0,8}(?![A-Za-z0-9])/g

/** As long as GitHub allows. Other hosts allow so much more that a hostile one could take seconds. */
const MAX_DESCRIPTION = 65_536

const proseOf = (description: string) =>
  description.slice(0, MAX_DESCRIPTION).replace(/^( {0,3})(```+|~~~+)[\s\S]*?(?:^\1?\2|$(?![\s\S]))|(?<!`)(`+)(?!`)[\s\S]*?(?<!`)\3(?!`)|<!--[\s\S]*?(?:-->|$(?![\s\S]))/gm, ' ')

/** A key, also as the text of a Markdown link. */
const ITEM = String.raw`\[?[A-Z0-9]{2,10}-[1-9]\d{0,8}(?![A-Z0-9])\]?(?:\([^)\s]*\))?`
const CLOSING = new RegExp(String.raw`(?<![\w-])(?:close[sd]?|fix(?:e[sd])?|resolve[sd]?):?[ \t]+${ITEM}(?:(?:\s*,\s*(?:and\s+)?|\s+and\s+)${ITEM})*`, 'gi')

/** The keys a description says it closes, as in "Closes ENG-142" or "Fixes ENG-1, ENG-2 and ENG-3". */
export const closingKeys = (description: string) => (proseOf(description).match(CLOSING) ?? []).flatMap((list) => list.match(PROSE_KEY) ?? [])

type Links = Pick<Database, 'select' | 'insert' | 'update' | 'delete'>

/**
 * Linking issues locks them until the transaction ends. This does it in a fixed order, as when one is deleted, which
 * locks those around it too. Whoever updates the links of several pull requests takes it first, for all their keys.
 */
export async function lockMentioned(tx: Links, workspaceId: string, keys: string[]) {
  if (keys.length === 0) return
  await tx
    .select({ id: issues.id })
    .from(issues)
    .where(and(eq(issues.workspaceId, workspaceId), inArray(issues.key, keys)))
    .orderBy(issues.id)
    .for('key share')
}

/** Brings the links in line with what is mentioned now. Links made or removed by hand stay as they are. */
export async function updateLinks(tx: Links, workspaceId: string, pullRequestId: string, keys: string[], closing: string[] = []) {
  await lockMentioned(tx, workspaceId, keys)
  const found = keys.length
    ? await tx
        .select({ id: issues.id, key: issues.key })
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
  const closed = found.filter(({ key }) => closing.includes(key)).map(({ id }) => id)
  await tx
    .update(pullRequestIssues)
    .set({ closes: closed.length > 0 ? inArray(pullRequestIssues.issueId, closed) : false })
    .where(eq(pullRequestIssues.pullRequestId, pullRequestId))
}

/** Whether another open pull request closes the issue too. */
function isClosedByOthers(database: Pick<Database, 'select'>) {
  const link = alias(pullRequestIssues, 'other_link')
  const pull = alias(pullRequests, 'other_pull')
  return exists(
    database
      .select({ one: sql`1` })
      .from(link)
      .innerJoin(pull, eq(pull.id, link.pullRequestId))
      .where(
        and(
          eq(link.issueId, pullRequestIssues.issueId),
          ne(link.pullRequestId, pullRequestIssues.pullRequestId),
          eq(link.closes, true),
          eq(link.removed, false),
          inArray(pull.state, ['open', 'draft']),
        ),
      ),
  )
}

/** The issues each of these pull requests is about, as far as someone sees them. `who`: null for Sprout itself. */
export async function issuesOf(database: Pick<Database, 'select'>, pullRequestIds: string[], who: Person | null) {
  if (pullRequestIds.length === 0) return []
  return database
    .select({
      pullRequestId: pullRequestIssues.pullRequestId,
      id: issues.id,
      key: issues.key,
      title: issues.title,
      status: issues.status,
      /** Whether merging it moves the issue to Done. One that others close too waits for the last of them. */
      closes: sql<boolean>`${and(pullRequestIssues.closes, teams.closeOnMerge, ne(issues.status, 'done'), not(isClosedByOthers(database)))}`,
    })
    .from(pullRequestIssues)
    .innerJoin(issues, eq(issues.id, pullRequestIssues.issueId))
    .innerJoin(teams, eq(teams.id, issues.teamId))
    .where(and(inArray(pullRequestIssues.pullRequestId, pullRequestIds), eq(pullRequestIssues.removed, false), who ? seesTeam(who, issues.teamId) : undefined))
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
