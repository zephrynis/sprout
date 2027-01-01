/** Changes to an issue that people, agents and merged pull requests can make, with their timeline entry and news in inboxes. */
import { and, asc, eq, inArray, or, sql } from 'drizzle-orm'
import { z } from 'zod'
import { type Person, seesTeam } from './access.ts'
import { keepUploads, releaseUploads } from './attachments.ts'
import type { Transaction } from './connections/lock.ts'
import type { Database } from './db/client.ts'
import { type Attachment, issueEvents, issueRelations, issueStatuses, issues } from './db/schema.ts'
import { ApiError, notFound } from './http.ts'
import { newlyMentioned } from './mentions.ts'
import { notify } from './notify.ts'

type StatusCategory = typeof issues.$inferSelect.status

export interface Author {
  /** Null for someone who merged a pull request at the host, and whom Sprout does not know. */
  userId: string | null
  /** Set if an agent does it on behalf of that person: its run, and which of its requests this is. */
  agent?: { runId: string; requestId: string }
  /** Set if merging this pull request does it. */
  pullRequestId?: string
}

/** Matches the issue that someone names, by its key or by its id, if they see its team. No key looks like an id. */
export const isIssue = (who: Person, keyOrId: string) =>
  and(eq(issues.workspaceId, who.workspaceId), seesTeam(who, issues.teamId), eq(z.uuid().safeParse(keyOrId).success ? issues.id : issues.key, keyOrId))

type Issue = Pick<typeof issues.$inferSelect, 'id' | 'workspaceId' | 'assigneeId' | 'createdById'>

const signed = ({ userId, agent, pullRequestId }: Author) => ({ actorId: userId, agentRunId: agent?.runId, agentRequestId: agent?.requestId, pullRequestId })

/** `parent`: the comment it is a reply to, which is not a reply itself. Returns its ID. */
export async function addComment(
  tx: Transaction,
  issue: Issue,
  { body, attachments = [], parent }: { body: string; attachments?: Attachment[]; parent: { id: string; actorId: string | null } | null },
  by: Author,
) {
  // Everyone who has already commented is following the conversation.
  const earlier = await tx
    .selectDistinct({ actorId: issueEvents.actorId })
    .from(issueEvents)
    .where(and(eq(issueEvents.issueId, issue.id), eq(issueEvents.type, 'commented')))
  const [comment] = await tx
    .insert(issueEvents)
    .values({ issueId: issue.id, parentId: parent?.id ?? null, type: 'commented', ...signed(by), body, attachments })
    .returning({ id: issueEvents.id })
  await keepUploads(tx, issue.workspaceId, body)
  await tx.update(issues).set({ updatedAt: new Date() }).where(eq(issues.id, issue.id))
  const news = { workspaceId: issue.workspaceId, issueId: issue.id, eventId: comment.id, actorId: by.agent ? null : by.userId }
  const mentioned = (await newlyMentioned(tx, issue.id, body)).map(({ id }) => id)
  await notify(tx, { ...news, type: 'mention', recipients: mentioned })
  await notify(tx, {
    ...news,
    type: 'comment',
    // Whoever started an agent wants to hear what it says.
    recipients: [issue.assigneeId, issue.createdById, parent?.actorId, ...earlier.map((row) => row.actorId), by.agent && by.userId].filter(
      (id) => !id || !mentioned.includes(id),
    ),
  })
  return comment.id
}

/**
 * Tells the members who are mentioned in an issue's description, each only once: it is saved while someone writes, who may
 * take a name out and put it back. `assigneeId`: who has just been told of the issue anyway.
 */
export async function announceMentions(
  tx: Transaction,
  issue: Pick<Issue, 'id' | 'workspaceId'>,
  { description, before, assigneeId }: { description: string; before?: string; assigneeId?: string },
  actorId: string,
) {
  const found = (await newlyMentioned(tx, issue.id, description, before)).filter(({ id }) => id !== actorId && id !== assigneeId)
  if (found.length === 0) return
  const earlier = await tx
    .select({ target: issueEvents.target })
    .from(issueEvents)
    .where(and(eq(issueEvents.issueId, issue.id), eq(issueEvents.type, 'mentioned')))
  const told = new Set(earlier.flatMap(({ target }) => target?.split(', ') ?? []))
  const mentioned = found.filter(({ username }) => !told.has(`@${username}`))
  if (mentioned.length === 0) return
  const [event] = await tx
    .insert(issueEvents)
    .values({ issueId: issue.id, type: 'mentioned', actorId, target: mentioned.map(({ username }) => `@${username}`).join(', ') })
    .returning({ id: issueEvents.id })
  await notify(tx, {
    workspaceId: issue.workspaceId,
    issueId: issue.id,
    eventId: event.id,
    type: 'mention',
    actorId,
    recipients: mentioned.map(({ id }) => id),
  })
}

/**
 * A status of the workspace, or the default one of a category. It stays as it is until the transaction ends.
 * Take it before locking any issue.
 */
export async function requireStatus(tx: Transaction, workspaceId: string, wanted: { id: string } | { category: StatusCategory }) {
  const [status] = await tx
    .select({ id: issueStatuses.id, name: issueStatuses.name, category: issueStatuses.category })
    .from(issueStatuses)
    .where(
      and(
        eq(issueStatuses.workspaceId, workspaceId),
        'id' in wanted ? eq(issueStatuses.id, wanted.id) : eq(issueStatuses.category, wanted.category),
      ),
    )
    .orderBy(asc(issueStatuses.position), asc(issueStatuses.id))
    .limit(1)
    .for('key share')
  if (!status) throw new ApiError(400, 'invalid_request', 'This status no longer exists.')
  return status
}

/** The issue has to be locked, and to have another status now. */
export async function changeStatus(tx: Transaction, issue: Issue, status: Awaited<ReturnType<typeof requireStatus>>, by: Author) {
  await tx.update(issues).set({ status: status.category, statusId: status.id, updatedAt: new Date() }).where(eq(issues.id, issue.id))
  const [event] = await tx
    .insert(issueEvents)
    .values({ issueId: issue.id, type: 'status_changed', ...signed(by), target: status.name })
    .returning({ id: issueEvents.id })
  await notify(tx, {
    workspaceId: issue.workspaceId,
    issueId: issue.id,
    eventId: event.id,
    type: 'status',
    actorId: by.agent ? null : by.userId,
    recipients: [issue.assigneeId, issue.createdById],
  })
}

/**
 * Keeps issues one level deep. Whether an issue can get a parent depends on other issues than the ones that change,
 * so everything that sets or removes a parent or a relation, or deletes an issue, or changes the statuses, waits here for its turn in the workspace.
 * Take it before locking any issue.
 */
export async function lockHierarchy(tx: Transaction, workspaceId: string) {
  await tx.execute(sql`select pg_advisory_xact_lock(hashtext('sprout.issues.hierarchy'), hashtext(${workspaceId}))`)
}

/**
 * Finds the issue that is to be the parent of `child`, or of a new issue if that is null. Refuses it if either has
 * no place for the other. Needs `lockHierarchy`.
 */
export async function requireParent(tx: Transaction, who: Person, parentKey: string, child: { id: string } | null) {
  const refuse = (reason: string) => new ApiError(400, 'invalid_request', `parentKey: ${reason}`)
  const [parent] = await tx
    .select({ id: issues.id, key: issues.key, parentId: issues.parentId })
    .from(issues)
    .where(isIssue(who, parentKey))
  if (!parent) throw refuse('issue does not exist.')
  if (parent.id === child?.id) throw refuse('an issue cannot be its own parent.')
  if (parent.parentId) throw refuse(`${parent.key} is a sub-issue, and cannot have sub-issues itself.`)
  if (child) {
    const [own] = await tx.select({ id: issues.id }).from(issues).where(eq(issues.parentId, child.id)).limit(1)
    if (own) throw refuse('an issue that has sub-issues cannot become one.')
  }
  return parent
}

/** What another issue is to one: it blocks it, waits for it, or is only related. */
export const RELATION_TYPES = ['blocked_by', 'blocking', 'related'] as const
export type RelationType = (typeof RELATION_TYPES)[number]
/** The same relation, as the other issue has it. */
const MIRRORED = { blocked_by: 'blocking', blocking: 'blocked_by', related: 'related' } as const satisfies Record<RelationType, RelationType>

/**
 * The issues that one has a relation with, oldest first. Leaves out those that the person does not see, unless
 * `withHidden` asks for them too: for changing what is stored, and never for showing it.
 */
export async function relationsOf(database: Pick<Database, 'select'>, who: Person, issueId: string, { withHidden = false } = {}) {
  const rows = await database
    .select({ id: issues.id, key: issues.key, title: issues.title, status: issues.status, firstId: issueRelations.issueId, stored: issueRelations.type })
    .from(issueRelations)
    .innerJoin(
      issues,
      or(
        and(eq(issueRelations.issueId, issueId), eq(issues.id, issueRelations.otherId)),
        and(eq(issueRelations.otherId, issueId), eq(issues.id, issueRelations.issueId)),
      ),
    )
    // The workspace is compared as well, so that nothing could ever show an issue from another one.
    .where(and(eq(issues.workspaceId, who.workspaceId), withHidden ? undefined : seesTeam(who, issues.teamId)))
    .orderBy(asc(issues.createdAt), asc(issues.id))
  return rows.map(({ firstId, stored, ...issue }) => ({
    issue,
    type: (stored === 'related' ? 'related' : firstId === issueId ? 'blocking' : 'blocked_by') as RelationType,
  }))
}

/**
 * Makes `otherKey` something else to the issue, or nothing with null. Both have it in their history, unless it was so
 * already. The person has to see both.
 */
export async function setRelation(tx: Transaction, who: Person, key: string, otherKey: string, type: RelationType | null, by: Author) {
  await lockHierarchy(tx, who.workspaceId)
  // In a fixed order, as when a merged pull request closes several.
  const found = await tx
    .select({ id: issues.id, key: issues.key })
    .from(issues)
    .where(or(isIssue(who, key), isIssue(who, otherKey)))
    .orderBy(issues.id)
    .for('no key update')
  const named = (keyOrId: string) => found.find((issue) => issue.key === keyOrId || issue.id === keyOrId.toLowerCase())
  const [issue, other] = [named(key), named(otherKey)]
  if (!issue || !other) throw notFound('Issue')
  if (issue.id === other.id) throw new ApiError(400, 'invalid_request', 'An issue cannot have a relation with itself.')

  const before = (await relationsOf(tx, who, issue.id)).find((relation) => relation.issue.id === other.id)?.type ?? null
  if (before === type) return
  if (before) {
    await tx
      .delete(issueRelations)
      .where(
        or(
          and(eq(issueRelations.issueId, issue.id), eq(issueRelations.otherId, other.id)),
          and(eq(issueRelations.issueId, other.id), eq(issueRelations.otherId, issue.id)),
        ),
      )
  }
  if (type) {
    const [first, second] = type === 'blocked_by' ? [other, issue] : [issue, other]
    await tx.insert(issueRelations).values({ issueId: first.id, otherId: second.id, type: type === 'related' ? 'related' : 'blocks' })
  }
  const now = (type ?? before)!
  const what = type ? 'added' : 'removed'
  await tx.insert(issueEvents).values([
    { issueId: issue.id, type: `${now}_${what}` as const, ...signed(by), target: other.key },
    { issueId: other.id, type: `${MIRRORED[now]}_${what}` as const, ...signed(by), target: issue.key },
  ])
  await tx.update(issues).set({ updatedAt: new Date() }).where(inArray(issues.id, [issue.id, other.id]))
}

/**
 * Deletes an issue. Its sub-issues and those it had a relation with stay, and their history says what they have lost.
 * Returns the attachments and shown files it had, which are to be removed once this is committed, or null if there is no such issue.
 */
export async function deleteIssue(tx: Transaction, who: Person, key: string, by: Author) {
  await lockHierarchy(tx, who.workspaceId)
  const [found] = await tx.select({ id: issues.id }).from(issues).where(isIssue(who, key))
  if (!found) return null
  const related = (await relationsOf(tx, who, found.id, { withHidden: true })).map((relation) => relation.issue.id)
  // Everything that changes below, at once and in a fixed order, as when a merged pull request closes several.
  // From here on nobody can comment, so no attachment is missed.
  const locked = await tx
    .select({ id: issues.id, key: issues.key, description: issues.description })
    .from(issues)
    .where(or(inArray(issues.id, [found.id, ...related]), eq(issues.parentId, found.id)))
    .orderBy(issues.id)
    .for('update')
  const issue = locked.find(({ id }) => id === found.id)
  if (!issue) return null
  const comments = await tx.select({ body: issueEvents.body, attachments: issueEvents.attachments }).from(issueEvents).where(eq(issueEvents.issueId, issue.id))
  const orphans = await tx
    .update(issues)
    .set({ parentId: null, updatedAt: new Date() })
    .where(eq(issues.parentId, issue.id))
    .returning({ id: issues.id })
  if (orphans.length > 0) {
    await tx
      .insert(issueEvents)
      .values(orphans.map(({ id }) => ({ issueId: id, type: 'parent_removed' as const, ...signed(by), target: issue.key })))
  }
  const relations = await relationsOf(tx, who, issue.id, { withHidden: true })
  if (relations.length > 0) {
    await tx
      .insert(issueEvents)
      .values(relations.map(({ issue: { id }, type }) => ({ issueId: id, type: `${MIRRORED[type]}_removed` as const, ...signed(by), target: issue.key })))
    await tx.update(issues).set({ updatedAt: new Date() }).where(inArray(issues.id, relations.map((relation) => relation.issue.id)))
  }
  const shown = await releaseUploads(tx, who.workspaceId, issue.id, [issue.description, ...comments.map(({ body }) => body ?? '')])
  await tx.delete(issues).where(eq(issues.id, issue.id))
  return [...comments.flatMap((comment) => comment.attachments), ...shown]
}
