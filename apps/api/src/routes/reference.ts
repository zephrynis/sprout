import { eq } from 'drizzle-orm'
import { Hono } from 'hono'
import type { AppEnv } from '../auth.ts'
import { db } from '../db/client.ts'
import { labels, projects, users, workspaceMembers } from '../db/schema.ts'

/** Read-only lists that the issue property pickers choose from. */
export const referenceRoutes = new Hono<AppEnv>()
  .get('/members', async (c) => {
    const rows = await db
      .select({ id: users.id, name: users.name, email: users.email })
      .from(workspaceMembers)
      .innerJoin(users, eq(users.id, workspaceMembers.userId))
      .where(eq(workspaceMembers.workspaceId, c.var.auth.workspace.id))
      .orderBy(users.name)
    return c.json(rows)
  })

  .get('/labels', async (c) => {
    const rows = await db
      .select({ id: labels.id, name: labels.name })
      .from(labels)
      .where(eq(labels.workspaceId, c.var.auth.workspace.id))
      .orderBy(labels.name)
    return c.json(rows)
  })

  .get('/projects', async (c) => {
    const rows = await db
      .select({ id: projects.id, name: projects.name })
      .from(projects)
      .where(eq(projects.workspaceId, c.var.auth.workspace.id))
      .orderBy(projects.name)
    return c.json(rows)
  })
