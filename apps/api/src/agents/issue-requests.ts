/**
 * What an agent may do with the issue its run was started from: read what others say there, comment,
 * and move it between Todo and In progress. See docs/agents-design.md, "Working with the issue".
 *
 * **The requests are hostile**, because repository code can send them as well. They never say which
 * issue: that comes from the run's own record, so no other can be reached. What people wrote is hostile
 * to the agent in turn, so each line of it is quoted, as in `feedback.ts`.
 */
import { and, asc, count, eq, gte, isNull, ne, or, sql } from 'drizzle-orm'
import { isTeam, seesRun } from '../access.ts'
import type { Transaction } from '../connections/lock.ts'
import { agentRunRepositories, agentRuns, issueEvents, issueStatuses, issues, teams, users, workspaceMembers } from '../db/schema.ts'
import { type Author, addComment, changeStatus, requireStatus } from '../issue-changes.ts'
import { type Claimed, type Run, whileMine } from './claim.ts'
import { name, on, quote, visible } from './feedback.ts'
import { commentHead } from './prompt.ts'
import type { AgentRequest } from './runner.ts'
import { isActive } from './runs.ts'

/** Comments and changes of status together. Each can end up in people's inboxes. */
export const MAX_CHANGES = 30
/** The runner takes answers of up to 10,000 characters. */
const MAX_ANSWER = 9_000
const MAX_COMMENT = 5_000
/** The text the starter saw was read a moment before the run was saved. Better to give a comment twice than never. */
const OVERLAP_MS = 10_000

export type IssueRequest = Extract<AgentRequest, { kind: 'comment' | 'read_comments' | 'set_status' }>
interface Answer {
  ok: boolean
  message: string
}
const yes = (message: string): Answer => ({ ok: true, message })
const no = (message: string): Answer => ({ ok: false, message })

const GONE = 'The issue is no longer there.'

/** Doing it again for the same request changes nothing, because an answer can get lost on its way. */
export const answerAboutIssue = (run: Claimed, request: IssueRequest): Promise<Answer> =>
  whileMine(run, async (tx, now) => {
    // Whoever makes the team private or takes the starter out of it waits too. See `lockTeam`.
    if (now.issueId) await tx.select({ id: teams.id }).from(teams).where(isTeam({ issueId: now.issueId })).for('share')
    // DELETE of this membership, or another role, must wait until the read or write commits.
    const [member] = now.starterId
      ? await tx
          .select({ userId: workspaceMembers.userId, seesIssue: sql<boolean>`${seesRun({ userId: now.starterId, workspaceId: now.workspaceId }, sql`${now.issueKey}::text`)}` })
          .from(workspaceMembers)
          .where(and(eq(workspaceMembers.workspaceId, now.workspaceId), eq(workspaceMembers.userId, now.starterId)))
          .for('share')
      : []
    const denied = !isActive(now) || now.stopRequestedAt ? no('This run has ended.') : !member ? no('The starter is no longer in this workspace.') : !member.seesIssue ? no('The starter can no longer see this issue.') : null
    if (request.kind === 'read_comments') return denied ?? readComments(tx, now, request.after)

    // Even a refusal or no-op must survive a lost answer: someone may move the issue before a retry.
    const key = request.id.toLowerCase()
    const earlier = now.issueAnswers[key]
    if (earlier) return denied ?? earlier
    const answer = denied ?? (await change(tx, now, request, member.userId))
    await tx.update(agentRuns).set({ issueAnswers: { ...now.issueAnswers, [key]: answer } }).where(eq(agentRuns.id, now.id))
    return answer
  })

type Issue = typeof issues.$inferSelect
const issueOf = (run: Run) =>
  and(run.issueId ? eq(issues.id, run.issueId) : sql`false`, eq(issues.workspaceId, run.workspaceId))

async function change(tx: Transaction, run: Run, request: Exclude<IssueRequest, { kind: 'read_comments' }>, userId: string) {
  const target = request.kind === 'set_status' ? await requireStatus(tx, run.workspaceId, { category: request.status }) : null
  const [issue] = await tx.select().from(issues).where(issueOf(run)).for('update')
  if (!issue) return no(GONE)
  if (request.kind === 'comment') {
    const opened = await tx.select({ visibility: agentRunRepositories.visibility }).from(agentRunRepositories).where(eq(agentRunRepositories.runId, run.id))
    if (run.offeredPrivate || run.openedPrivateAt || !opened.length || opened.some(({ visibility }) => visibility !== 'public')) {
      return no('Only runs with public repositories can post comments. Everyone in the workspace can read them, even without access to private code.')
    }
  }
  const [{ made }] = await tx.select({ made: count() }).from(issueEvents).where(eq(issueEvents.agentRunId, run.id))
  if (made >= MAX_CHANGES) return no(`This run has commented and changed the status ${MAX_CHANGES} times, which is as often as it may.`)
  const by: Author = { userId, agent: { runId: run.id, requestId: request.id } }
  return request.kind === 'comment' ? comment(tx, issue, request, by) : setStatus(tx, issue, target!, by)
}

async function statusOf(tx: Transaction, issue: Issue) {
  const [status] = await tx
    .select({ name: issueStatuses.name })
    .from(issues)
    .innerJoin(issueStatuses, eq(issueStatuses.id, issues.statusId))
    .where(eq(issues.id, issue.id))
  return `The status of the issue is ${name(status.name)}`
}

async function comment(tx: Transaction, issue: Issue, request: Extract<IssueRequest, { kind: 'comment' }>, by: Author) {
  const body = visible(request.body).trim()
  if (!body) return no('There is nothing in this comment that people could see.')
  let parent: { id: string; actorId: string | null } | null = null
  if (request.replyTo) {
    const [found] = await tx
      .select({ id: issueEvents.id, parentId: issueEvents.parentId, actorId: issueEvents.actorId })
      .from(issueEvents)
      .where(and(eq(issueEvents.id, request.replyTo), eq(issueEvents.issueId, issue.id), eq(issueEvents.type, 'commented')))
    if (!found) return no('This issue has no comment with that ID.')
    // Threads are one level deep, so an answer to a reply goes below it in the same thread.
    parent = { id: found.parentId ?? found.id, actorId: found.actorId }
  }
  return yes(`Posted. Its ID is ${await addComment(tx, issue, { body, parent }, by)}.`)
}

async function setStatus(tx: Transaction, issue: Issue, target: Awaited<ReturnType<typeof requireStatus>>, by: Author) {
  if (issue.status === target.category) return yes(`${await statusOf(tx, issue)} already.`)
  // Someone put it there while the agent worked, or before it was sent back to a pull request.
  if (issue.status !== 'todo' && issue.status !== 'in_progress') {
    return no(`${await statusOf(tx, issue)}. Only a person can change that.`)
  }
  await changeStatus(tx, issue, target, by)
  return yes(`${await statusOf(tx, issue)} now.`)
}

async function readComments(tx: Transaction, run: Run, after: string | undefined) {
  const [issue] = await tx.select().from(issues).where(issueOf(run))
  if (!issue) return no(GONE)
  const onIssue = and(eq(issueEvents.issueId, issue.id), eq(issueEvents.type, 'commented'))
  if (after) {
    const [known] = await tx.select({ id: issueEvents.id }).from(issueEvents).where(and(onIssue, eq(issueEvents.id, after)))
    if (!known) return no('This issue has no comment with that ID.')
  }
  const rows = await tx
    .select({
      ...{ id: issueEvents.id, parentId: issueEvents.parentId, body: issueEvents.body, createdAt: issueEvents.createdAt },
      ...{ name: users.name, agentRunId: issueEvents.agentRunId },
    })
    .from(issueEvents)
    .leftJoin(users, eq(users.id, issueEvents.actorId))
    .where(
      and(
        onIssue,
        // Those with only a file have nothing to read.
        ne(issueEvents.body, ''),
        // It knows what it said itself.
        or(isNull(issueEvents.agentRunId), ne(issueEvents.agentRunId, run.id)),
        after
          ? // Compared in the database, which counts time more finely than JavaScript.
            sql`(${issueEvents.createdAt}, ${issueEvents.id}) > (select e.created_at, e.id from ${issueEvents} e where e.id = ${after})`
          : gte(issueEvents.createdAt, new Date(run.createdAt.getTime() - OVERLAP_MS)),
      ),
    )
    .orderBy(asc(issueEvents.createdAt), asc(issueEvents.id))
    .limit(50)

  const status = `${await statusOf(tx, issue)}.`
  if (rows.length === 0) return yes(`${status} There are no new comments.`)
  const shown: string[] = []
  let left = MAX_ANSWER
  for (const row of rows) {
    const text = `${commentHead({ ...row, name: row.name && name(row.name) })} ${on(row.createdAt)}:\n\n${quote(row.body ?? '', MAX_COMMENT)}`
    left -= text.length + 2
    if (left < 0) break
    shown.push(text)
  }
  const last = rows[shown.length - 1].id
  const isAll = shown.length === rows.length && rows.length < 50
  return yes([status, ...shown, isAll ? `These are all. For later ones, read those after ${last}.` : `There are more. Read those after ${last}.`].join('\n\n'))
}
