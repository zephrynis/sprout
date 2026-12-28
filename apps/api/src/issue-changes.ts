/** Changes to an issue that both people and agents can make, with their timeline entry and news in inboxes. */
import { and, eq } from 'drizzle-orm'
import type { Transaction } from './connections/lock.ts'
import { type Attachment, issueEvents, issues } from './db/schema.ts'
import { notify } from './notify.ts'

export const STATUS_NAME: Record<typeof issues.$inferSelect.status, string> = {
  backlog: 'Backlog',
  todo: 'Todo',
  in_progress: 'In progress',
  done: 'Done',
}

export interface Author {
  userId: string
  /** Set if an agent does it on behalf of that person: its run, and which of its requests this is. */
  agent?: { runId: string; requestId: string }
}

type Issue = Pick<typeof issues.$inferSelect, 'id' | 'workspaceId' | 'assigneeId' | 'createdById'>

const signed = ({ userId, agent }: Author) => ({ actorId: userId, agentRunId: agent?.runId, agentRequestId: agent?.requestId })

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
  await tx.update(issues).set({ updatedAt: new Date() }).where(eq(issues.id, issue.id))
  await notify(tx, {
    workspaceId: issue.workspaceId,
    issueId: issue.id,
    eventId: comment.id,
    type: 'comment',
    actorId: by.agent ? null : by.userId,
    // Whoever started an agent wants to hear what it says.
    recipients: [issue.assigneeId, issue.createdById, parent?.actorId, ...earlier.map((row) => row.actorId), by.agent && by.userId],
  })
  return comment.id
}

/** The issue has to be locked, and to have another status now. */
export async function changeStatus(tx: Transaction, issue: Issue, status: keyof typeof STATUS_NAME, by: Author) {
  await tx.update(issues).set({ status, updatedAt: new Date() }).where(eq(issues.id, issue.id))
  const [event] = await tx
    .insert(issueEvents)
    .values({ issueId: issue.id, type: 'status_changed', ...signed(by), target: STATUS_NAME[status] })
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
