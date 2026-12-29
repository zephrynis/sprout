/**
 * Works out what happened to a pull request by comparing what Sprout knew with what the host says
 * now, tells the people it concerns and closes issues. Always runs with the pull request's row locked, and each
 * event has a key that can only be used once, so an event and a poll cannot both report it.
 *
 * People are recognised by the accounts they have connected. Nobody is told about what they did
 * themselves, whether at the host or from Sprout.
 */
import { and, eq, inArray, ne } from 'drizzle-orm'
import { whoSees } from '../access.ts'
import type { Conversation, HostUser, PullDetail } from '../connections/code-host.ts'
import type { Transaction } from '../connections/lock.ts'
import {
  connections,
  issues,
  notificationSettings,
  notifications,
  pullRequestEvents,
  pullRequestIssues,
  workspaceMembers,
} from '../db/schema.ts'
import { changeStatus, requireStatus } from '../issue-changes.ts'
import { issuesOf } from './links.ts'
import type { RepositoryRow } from './repositories.ts'
import type { PullRow } from './sync.ts'

export type PullEventType =
  | 'review_requested'
  | 'approved'
  | 'changes_requested'
  | 'reviewed'
  | 'commented'
  | 'checks_failed'
  | 'merged'
  | 'closed'
  | 'opened'
  | 'auto_merge_stopped'

/** Which switch in someone's settings covers which event. */
const SETTING: Partial<Record<PullEventType, 'pullRequestComments' | 'pullRequestChecks'>> = {
  commented: 'pullRequestComments',
  checks_failed: 'pullRequestChecks',
}

const DAY = 24 * 60 * 60_000
/** Allows for clocks that differ, and for comments written while the last reading was going on. */
const OVERLAP = 10 * 60_000

interface Event {
  type: PullEventType
  key: string
  actor: HostUser | null
}

/** Records events that have not been seen before, and returns those. */
async function record(tx: Transaction, pullRequestId: string, events: Event[]) {
  if (events.length === 0) return []
  const unique = [...new Map(events.map((event) => [event.key, event])).values()]
  const rows = await tx
    .insert(pullRequestEvents)
    .values(unique.map(({ type, key, actor }) => ({ pullRequestId, type, key, actorId: actor?.id ?? null, actorName: actor?.name ?? null })))
    .onConflictDoNothing()
    .returning({ id: pullRequestEvents.id, key: pullRequestEvents.key })
  return rows.map(({ id, key }) => ({ id, ...unique.find((event) => event.key === key)! }))
}

/** Members of the workspace who have connected any of these accounts. */
async function usersOf(tx: Transaction, repository: RepositoryRow, accountIds: string[]) {
  const wanted = [...new Set(accountIds)]
  if (wanted.length === 0) return []
  const rows = await tx
    .selectDistinct({ userId: workspaceMembers.userId })
    .from(connections)
    .innerJoin(workspaceMembers, and(eq(workspaceMembers.userId, connections.userId), eq(workspaceMembers.workspaceId, repository.workspaceId)))
    .where(and(eq(connections.integrationId, repository.integrationId), eq(connections.ownerType, 'personal'), inArray(connections.accountId, wanted)))
  return rows.map(({ userId }) => userId)
}

/** Those responsible for the issues this pull request is about, if they still see them. */
async function peopleOfIssues(tx: Transaction, pullRequestId: string) {
  const rows = await tx
    .select({ issueId: issues.id, teamId: issues.teamId, assigneeId: issues.assigneeId, createdById: issues.createdById })
    .from(pullRequestIssues)
    .innerJoin(issues, eq(issues.id, pullRequestIssues.issueId))
    .where(and(eq(pullRequestIssues.pullRequestId, pullRequestId), eq(pullRequestIssues.removed, false)))
  const userIds = new Set<string>()
  for (const { teamId, assigneeId, createdById } of rows) {
    // Someone may have left the workspace or the team since they filed the issue.
    for (const id of await whoSees(tx, { id: teamId }, [assigneeId, createdById].filter((id) => id !== null))) userIds.add(id)
  }
  return { issueIds: rows.map(({ issueId }) => issueId), userIds: [...userIds] }
}

async function tell(tx: Transaction, repository: RepositoryRow, event: { id: string; type: PullEventType; actor: HostUser | null }, userIds: string[]) {
  const self = event.actor ? await usersOf(tx, repository, [event.actor.id]) : []
  const wanted = [...new Set(userIds)].filter((id) => !self.includes(id))
  if (wanted.length === 0) return
  const setting = SETTING[event.type] ?? 'pullRequestActivity'
  const off = await tx
    .select({ userId: notificationSettings.userId })
    .from(notificationSettings)
    .where(and(inArray(notificationSettings.userId, wanted), eq(notificationSettings[setting], false)))
  const muted = new Set(off.map(({ userId }) => userId))
  // Pull requests are not for guests, who may have connected an account all the same.
  const members = await tx
    .select({ userId: workspaceMembers.userId })
    .from(workspaceMembers)
    .where(and(eq(workspaceMembers.workspaceId, repository.workspaceId), inArray(workspaceMembers.userId, wanted), ne(workspaceMembers.role, 'guest')))
  const rows = members
    .map(({ userId }) => userId)
    .filter((id) => !muted.has(id))
    .map((userId) => ({ workspaceId: repository.workspaceId, userId, pullRequestEventId: event.id, type: 'pull_request' as const }))
  if (rows.length > 0) await tx.insert(notifications).values(rows)
}

/** Moves the issues that a pull request closes to Done, now that it is merged. */
async function closeIssues(tx: Transaction, repository: RepositoryRow, pullRequestId: string, mergedBy: HostUser | null) {
  const done = await requireStatus(tx, repository.workspaceId, { category: 'done' })
  const locked = await tx
    .select({ id: issues.id, workspaceId: issues.workspaceId, assigneeId: issues.assigneeId, createdById: issues.createdById })
    .from(issues)
    .innerJoin(pullRequestIssues, eq(pullRequestIssues.issueId, issues.id))
    .where(and(eq(pullRequestIssues.pullRequestId, pullRequestId), eq(pullRequestIssues.closes, true)))
    .orderBy(issues.id)
    .for('no key update', { of: issues })
  if (locked.length === 0) return
  // Asked once they are locked, so that of two merged at the same time the later one sees the other as merged.
  const closing = (await issuesOf(tx, [pullRequestId], null)).filter(({ closes }) => closes)
  const [userId = null] = mergedBy ? await usersOf(tx, repository, [mergedBy.id]) : []
  for (const issue of locked) {
    if (closing.some(({ id }) => id === issue.id)) await changeStatus(tx, issue, done, { userId, pullRequestId })
  }
}

/** Anything older is not news: it happened before the repository was shown, or during a long outage. */
const newsSince = (repository: RepositoryRow) => new Date(Math.max(repository.createdAt.getTime(), Date.now() - DAY))

/** Checks fail once for each push, however many of them do. */
export async function noteChecks(tx: Transaction, repository: RepositoryRow, before: PullRow, after: PullRow) {
  if (after.checksState !== 'failing' || !['open', 'draft'].includes(after.state)) return
  const [event] = await record(tx, after.id, [{ type: 'checks_failed', key: `checks:${after.headSha}`, actor: null }])
  // Seen for the first time while already failing, on something older than Sprout's knowledge of it.
  const isNews = before.syncedAt !== null || after.openedAt > newsSince(repository)
  if (event && isNews && after.authorId) await tell(tx, repository, event, await usersOf(tx, repository, [after.authorId]))
}

export async function noteChanges(
  tx: Transaction,
  repository: RepositoryRow,
  before: PullRow,
  after: PullRow,
  detail: PullDetail,
  conversation: Conversation | null,
) {
  const since = newsSince(repository)
  const isOpen = after.state === 'open' || after.state === 'draft'
  const isNew = after.openedAt > since
  /** Changes without a time of their own are news if Sprout has known the pull request, and it changed lately. */
  const isRecent = (before.syncedAt !== null || isNew) && after.hostUpdatedAt > since
  const author = after.authorId ? await usersOf(tx, repository, [after.authorId]) : []
  const linked = await peopleOfIssues(tx, after.id)

  await noteChecks(tx, repository, before, after)

  // --- Opened, merged, closed -----------------------------------------------------------------
  if (isOpen && linked.issueIds.length > 0) {
    const events = await record(tx, after.id, linked.issueIds.map((id) => ({ type: 'opened', key: `opened:${id}`, actor: detail.author })))
    if (events.length > 0 && isNew) await tell(tx, repository, events[0], linked.userIds)
  }
  const endedAt = after.state === 'merged' ? after.mergedAt : after.state === 'closed' ? after.closedAt : null
  if (endedAt) {
    const type = after.state as 'merged' | 'closed'
    const [event] = await record(tx, after.id, [{ type, key: `${type}:${endedAt.toISOString()}`, actor: detail.endedBy }])
    // When the host does not say who did it, it may well have been the author.
    if (event && endedAt > since) await tell(tx, repository, event, [...linked.userIds, ...(detail.endedBy ? author : [])])
    if (event && type === 'merged' && endedAt > repository.createdAt) await closeIssues(tx, repository, after.id, detail.endedBy)
  }
  if (before.autoMerge && !after.autoMerge && isOpen) {
    const [event] = await record(tx, after.id, [{ type: 'auto_merge_stopped', key: `auto-merge:${after.hostUpdatedAt.toISOString()}`, actor: null }])
    if (event && isRecent) await tell(tx, repository, event, author)
  }

  // --- Reviews ------------------------------------------------------------------------------------
  const waiting = (row: PullRow) => row.reviewers.filter(({ state }) => state === 'pending')
  const asked = waiting(after).filter(({ id }) => !waiting(before).some((other) => other.id === id))
  for (const person of asked) {
    const key = `requested:${person.id}:${after.hostUpdatedAt.toISOString()}`
    const [event] = await record(tx, after.id, [{ type: 'review_requested', key, actor: null }])
    if (event && isRecent && isOpen) await tell(tx, repository, event, await usersOf(tx, repository, [person.id]))
  }
  // A review with no words of its own only holds line comments, which are reported as comments.
  const given = detail.reviews.filter(({ verdict, body }) => verdict !== 'commented' || body.trim() !== '')
  const reviews = await record(
    tx,
    after.id,
    given.map((review) => ({
      type: review.verdict === 'commented' ? 'reviewed' : review.verdict,
      key: `review:${review.id}`,
      actor: review.author,
    })),
  )
  const told = new Set<string>()
  for (const event of reviews) {
    const review = given.find(({ id }) => event.key === `review:${id}`)!
    if (review.at <= since || review.author?.id === after.authorId) continue
    if (review.author) told.add(review.author.id)
    await tell(tx, repository, event, author)
  }

  // --- Comments ----------------------------------------------------------------------------------------
  if (!conversation) return
  const cursor = new Date(Math.max(since.getTime(), (before.syncedAt?.getTime() ?? 0) - OVERLAP))
  const written = [
    ...conversation.comments.map((comment) => ({ comment, thread: [] as string[] })),
    ...conversation.threads.flatMap((thread) =>
      thread.comments.map((comment) => ({ comment, thread: thread.comments.flatMap(({ author: person }) => (person ? [person.id] : [])) })),
    ),
  ].filter(({ comment }) => comment.createdAt > cursor && comment.author && !comment.isBot)
  const events = await record(tx, after.id, written.map(({ comment }) => ({ type: 'commented', key: `comment:${comment.id}`, actor: comment.author })))
  const fresh = written.filter(({ comment }) => events.some(({ key }) => key === `comment:${comment.id}`))
  // Someone who leaves ten comments at once is one piece of news.
  for (const accountId of new Set(fresh.map(({ comment }) => comment.author!.id))) {
    const theirs = fresh.filter(({ comment }) => comment.author!.id === accountId)
    const others = await usersOf(tx, repository, theirs.flatMap(({ thread }) => thread))
    // The author has just been told about the review these came with.
    const recipients = told.has(accountId) ? others.filter((id) => !author.includes(id)) : [...author, ...others]
    await tell(tx, repository, events.find(({ key }) => key === `comment:${theirs[0].comment.id}`)!, recipients)
  }
}
