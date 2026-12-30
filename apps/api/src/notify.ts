import { whoSees } from './access.ts'
import type { Database } from './db/client.ts'
import { type agentRuns, notifications } from './db/schema.ts'

/** Tells the person who started a run that it has ended. What is said about it is read from the run. */
export async function notifyOfRun(
  database: Pick<Database, 'insert'>,
  run: Pick<typeof agentRuns.$inferSelect, 'id' | 'workspaceId' | 'starterId'>,
) {
  if (!run.starterId) return
  await database.insert(notifications).values({ workspaceId: run.workspaceId, userId: run.starterId, agentRunId: run.id, type: 'agent' })
}

/**
 * Puts a timeline event in people's inboxes. The person who caused the event
 * is never notified about it, nor is anyone who does not see the issue, and nobody is notified twice. An agent is nobody here
 * (`actorId` null), so whoever started it can be told what it did.
 */
export async function notify(
  database: Database,
  event: {
    workspaceId: string
    issueId: string
    eventId: string
    type: (typeof notifications.$inferInsert)['type']
    actorId: string | null
    /** Candidate recipients; nulls (e.g. no assignee) are ignored. */
    recipients: (string | null | undefined)[]
  },
) {
  const userIds = new Set(event.recipients.filter((id): id is string => typeof id === 'string'))
  if (event.actorId) userIds.delete(event.actorId)
  // Someone who was responsible for the issue may not see it any more.
  const seeing = await whoSees(database, { issueId: event.issueId }, [...userIds])
  if (seeing.size === 0) return
  await database.insert(notifications).values(
    [...userIds].filter((userId) => seeing.has(userId)).map((userId) => ({
      workspaceId: event.workspaceId,
      userId,
      issueId: event.issueId,
      eventId: event.eventId,
      type: event.type,
    })),
  )
}
