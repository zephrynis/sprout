import type { Database } from './db/client.ts'
import { notifications } from './db/schema.ts'

/**
 * Puts a timeline event in people's inboxes. The person who caused the event
 * is never notified about it, and nobody is notified twice.
 */
export async function notify(
  database: Database,
  event: {
    workspaceId: string
    issueId: string
    eventId: string
    type: (typeof notifications.$inferInsert)['type']
    actorId: string
    /** Candidate recipients; nulls (e.g. no assignee) are ignored. */
    recipients: (string | null | undefined)[]
  },
) {
  const userIds = new Set(event.recipients.filter((id): id is string => typeof id === 'string'))
  userIds.delete(event.actorId)
  if (userIds.size === 0) return
  await database.insert(notifications).values(
    [...userIds].map((userId) => ({
      workspaceId: event.workspaceId,
      userId,
      issueId: event.issueId,
      eventId: event.eventId,
      type: event.type,
    })),
  )
}
