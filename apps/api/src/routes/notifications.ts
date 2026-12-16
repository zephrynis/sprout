import { and, desc, eq, isNotNull, isNull, sql } from 'drizzle-orm'
import { Hono } from 'hono'
import { z } from 'zod'
import type { AppEnv, Auth } from '../auth.ts'
import { db } from '../db/client.ts'
import { issueEvents, issues, notifications, users } from '../db/schema.ts'
import { ApiError, jsonBody, notFound } from '../http.ts'

const readBody = z.object({ read: z.boolean() })

/** Notifications are always scoped to the signed-in user in their current workspace. */
const mine = (auth: Auth) =>
  and(eq(notifications.userId, auth.user.id), eq(notifications.workspaceId, auth.workspace.id))

export const notificationRoutes = new Hono<AppEnv>()
  /** The inbox, newest first. Each entry carries enough of its issue to show in a list. */
  .get('/', async (c) => {
    const rows = await db
      .select({
        id: notifications.id,
        type: notifications.type,
        read: sql<boolean>`${notifications.readAt} is not null`,
        createdAt: notifications.createdAt,
        actorId: issueEvents.actorId,
        actorName: users.name,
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
      .limit(200)

    return c.json(
      rows.map(({ actorId, actorName, ...row }) => ({
        ...row,
        actor: actorId && actorName ? { id: actorId, name: actorName } : null,
      })),
    )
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
