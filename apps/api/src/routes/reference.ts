import { and, eq, inArray } from 'drizzle-orm'
import { Hono } from 'hono'
import { z } from 'zod'
import { type AppEnv, refuseGuests, requireOwner } from '../auth.ts'
import { db } from '../db/client.ts'
import { labels } from '../db/schema.ts'
import { ApiError, jsonBody, notFound } from '../http.ts'
import { isUniqueViolation } from './auth.ts'

const nameBody = z.object({ name: z.string().trim().min(1).max(60) })
const deleteBody = z.object({ ids: z.array(z.uuid()).min(1).max(1000) })
const columns = { id: labels.id, name: labels.name }
const nameTaken = () => new ApiError(409, 'name_taken', 'A label with this name already exists.')

/** Labels: the workspace-wide list that issues choose from. Members add to it, and owners change what is there. */
export const referenceRoutes = new Hono<AppEnv>()
  .get('/labels', async (c) => {
    const rows = await db.select(columns).from(labels).where(eq(labels.workspaceId, c.var.auth.workspace.id)).orderBy(labels.name)
    return c.json(rows)
  })

  .post('/labels', refuseGuests, jsonBody(nameBody), async (c) => {
    const [label] = await db
      .insert(labels)
      .values({ workspaceId: c.var.auth.workspace.id, name: c.req.valid('json').name })
      // The unique constraint on (workspace, name) decides, so two requests at once cannot both win.
      .onConflictDoNothing()
      .returning(columns)
    if (!label) throw nameTaken()
    return c.json(label, 201)
  })

  .patch('/labels/:id', requireOwner, jsonBody(nameBody), async (c) => {
    const id = c.req.param('id')
    if (!z.uuid().safeParse(id).success) throw notFound('Label')
    try {
      const [label] = await db
        .update(labels)
        .set(c.req.valid('json'))
        .where(and(eq(labels.workspaceId, c.var.auth.workspace.id), eq(labels.id, id)))
        .returning(columns)
      if (!label) throw notFound('Label')
      return c.json(label)
    } catch (error) {
      if (isUniqueViolation(error)) throw nameTaken()
      throw error
    }
  })

  /** Deletes labels, and takes them off every issue that has them. Those that are gone already are skipped. */
  .post('/labels/delete', requireOwner, jsonBody(deleteBody), async (c) => {
    const chosen = db
      .select({ id: labels.id })
      .from(labels)
      .where(and(eq(labels.workspaceId, c.var.auth.workspace.id), inArray(labels.id, c.req.valid('json').ids)))
      // The order in which issues lock them too, so that neither waits for the other forever.
      .orderBy(labels.id)
      .for('update')
    await db.delete(labels).where(inArray(labels.id, chosen))
    return c.body(null, 204)
  })
