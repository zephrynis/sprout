import { eq } from 'drizzle-orm'
import { Hono } from 'hono'
import { z } from 'zod'
import { type AppEnv, refuseGuests } from '../auth.ts'
import { db } from '../db/client.ts'
import { labels } from '../db/schema.ts'
import { ApiError, jsonBody } from '../http.ts'

const nameBody = z.object({ name: z.string().trim().min(1).max(60) })

/** Labels: the workspace-wide list that issues choose from. */
export const referenceRoutes = new Hono<AppEnv>()
  .get('/labels', async (c) => {
    const rows = await db
      .select({ id: labels.id, name: labels.name })
      .from(labels)
      .where(eq(labels.workspaceId, c.var.auth.workspace.id))
      .orderBy(labels.name)
    return c.json(rows)
  })

  .post('/labels', refuseGuests, jsonBody(nameBody), async (c) => {
    const [label] = await db
      .insert(labels)
      .values({ workspaceId: c.var.auth.workspace.id, name: c.req.valid('json').name })
      // The unique constraint on (workspace, name) decides, so two requests at once cannot both win.
      .onConflictDoNothing()
      .returning({ id: labels.id, name: labels.name })
    if (!label) throw new ApiError(409, 'name_taken', 'A label with this name already exists.')
    return c.json(label, 201)
  })
