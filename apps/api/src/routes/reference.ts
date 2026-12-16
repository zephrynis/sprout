import { eq } from 'drizzle-orm'
import { Hono } from 'hono'
import { z } from 'zod'
import type { AppEnv } from '../auth.ts'
import { db } from '../db/client.ts'
import { labels, projects } from '../db/schema.ts'
import { ApiError, jsonBody } from '../http.ts'

const nameBody = z.object({ name: z.string().trim().min(1).max(60) })

/** Labels and projects: the workspace-wide lists that issue properties choose from. */
export const referenceRoutes = new Hono<AppEnv>()
  .get('/labels', async (c) => {
    const rows = await db
      .select({ id: labels.id, name: labels.name })
      .from(labels)
      .where(eq(labels.workspaceId, c.var.auth.workspace.id))
      .orderBy(labels.name)
    return c.json(rows)
  })

  .post('/labels', jsonBody(nameBody), async (c) => {
    const [label] = await db
      .insert(labels)
      .values({ workspaceId: c.var.auth.workspace.id, name: c.req.valid('json').name })
      // The unique constraint on (workspace, name) decides, so two requests at once cannot both win.
      .onConflictDoNothing()
      .returning({ id: labels.id, name: labels.name })
    if (!label) throw new ApiError(409, 'name_taken', 'A label with this name already exists.')
    return c.json(label, 201)
  })

  .get('/projects', async (c) => {
    const rows = await db
      .select({ id: projects.id, name: projects.name })
      .from(projects)
      .where(eq(projects.workspaceId, c.var.auth.workspace.id))
      .orderBy(projects.name)
    return c.json(rows)
  })

  .post('/projects', jsonBody(nameBody), async (c) => {
    const [project] = await db
      .insert(projects)
      .values({ workspaceId: c.var.auth.workspace.id, name: c.req.valid('json').name })
      .onConflictDoNothing()
      .returning({ id: projects.id, name: projects.name })
    if (!project) throw new ApiError(409, 'name_taken', 'A project with this name already exists.')
    return c.json(project, 201)
  })
