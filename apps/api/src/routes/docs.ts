import { and, desc, eq, sql } from 'drizzle-orm'
import { Hono } from 'hono'
import { z } from 'zod'
import type { AppEnv, Auth } from '../auth.ts'
import { db } from '../db/client.ts'
import { documents, teams } from '../db/schema.ts'
import { ApiError, jsonBody, notFound } from '../http.ts'

const title = z.string().trim().min(1).max(200)
const content = z.string().max(100_000)

const createBody = z.object({ teamId: z.uuid(), title, content: content.optional() })
const updateBody = z
  .object({
    title,
    content,
    /** The `revision` that the new content was written on top of. */
    baseRevision: z.number().int(),
  })
  .partial()

/** What lists show. The content is only sent with a single document. */
const listed = {
  id: documents.id,
  teamId: documents.teamId,
  title: documents.title,
  createdById: documents.createdById,
  updatedById: documents.updatedById,
  createdAt: documents.createdAt,
  updatedAt: documents.updatedAt,
}
const whole = { ...listed, content: documents.content, revision: documents.revision }

/** Only finds documents of the workspace. */
function isDoc(auth: Auth, id: string) {
  if (!z.uuid().safeParse(id).success) throw notFound('Document')
  return and(eq(documents.id, id), eq(documents.workspaceId, auth.workspace.id))
}

/** The documents of teams. As with everything of a team, anyone in the workspace can read and change them. */
export const docRoutes = new Hono<AppEnv>()
  .get('/', async (c) => {
    const teamId = c.req.query('teamId')
    if (teamId !== undefined && !z.uuid().safeParse(teamId).success) {
      throw new ApiError(400, 'invalid_request', 'teamId: must be a team id.')
    }
    const rows = await db
      .select(listed)
      .from(documents)
      .where(and(eq(documents.workspaceId, c.var.auth.workspace.id), teamId ? eq(documents.teamId, teamId) : undefined))
      .orderBy(desc(documents.updatedAt), desc(documents.id))
    return c.json(rows)
  })

  .get('/:id', async (c) => {
    const [doc] = await db.select(whole).from(documents).where(isDoc(c.var.auth, c.req.param('id')))
    if (!doc) throw notFound('Document')
    return c.json(doc)
  })

  .post('/', jsonBody(createBody), async (c) => {
    const { user, workspace } = c.var.auth
    const input = c.req.valid('json')
    const [team] = await db
      .select({ id: teams.id })
      .from(teams)
      .where(and(eq(teams.id, input.teamId), eq(teams.workspaceId, workspace.id)))
    if (!team) throw new ApiError(400, 'invalid_request', 'teamId: this team does not exist.')
    const [doc] = await db
      .insert(documents)
      .values({ workspaceId: workspace.id, ...input, createdById: user.id, updatedById: user.id })
      .returning(whole)
    return c.json(doc, 201)
  })

  .patch('/:id', jsonBody(updateBody), async (c) => {
    const { auth } = c.var
    const where = isDoc(auth, c.req.param('id'))
    const { baseRevision, ...changes } = c.req.valid('json')
    const doc = await db.transaction(async (tx) => {
      // Locked, so that of two people who save at once, the second is told of the first.
      const [before] = await tx.select(whole).from(documents).where(where).for('update')
      if (!before) throw notFound('Document')
      const isRewritten = changes.content !== undefined && changes.content !== before.content
      if (isRewritten && baseRevision !== undefined && baseRevision !== before.revision) {
        throw new ApiError(409, 'doc_changed', 'Someone else has changed this document since you opened it.')
      }
      if (!isRewritten && (changes.title === undefined || changes.title === before.title)) return before
      const [after] = await tx
        .update(documents)
        .set({ ...changes, updatedById: auth.user.id, updatedAt: sql`now()`, revision: before.revision + (isRewritten ? 1 : 0) })
        .where(where)
        .returning(whole)
      return after
    })
    return c.json(doc)
  })

  .delete('/:id', async (c) => {
    const [deleted] = await db.delete(documents).where(isDoc(c.var.auth, c.req.param('id'))).returning({ id: documents.id })
    if (!deleted) throw notFound('Document')
    return c.body(null, 204)
  })
