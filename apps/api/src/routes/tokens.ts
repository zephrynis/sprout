import { randomBytes } from 'node:crypto'
import { and, eq } from 'drizzle-orm'
import { Hono } from 'hono'
import { z } from 'zod'
import { API_TOKEN_PREFIX, type AppEnv, hashToken, requireSession } from '../auth.ts'
import { db } from '../db/client.ts'
import { apiTokens } from '../db/schema.ts'
import { ApiError, jsonBody, notFound } from '../http.ts'

const MAX_TOKENS = 20

const createBody = z.object({ name: z.string().trim().min(1).max(60) })

const tokenColumns = {
  id: apiTokens.id,
  name: apiTokens.name,
  createdAt: apiTokens.createdAt,
  lastUsedAt: apiTokens.lastUsedAt,
}

/**
 * The caller's own API tokens for the current workspace. A token acts as its owner in that
 * workspace, for the REST API and the MCP endpoint. These routes need a browser session.
 */
export const tokenRoutes = new Hono<AppEnv>()
  .use(async (c, next) => {
    requireSession(c.var.auth)
    await next()
  })

  .get('/', async (c) => {
    const { user, workspace } = c.var.auth
    const rows = await db
      .select(tokenColumns)
      .from(apiTokens)
      .where(and(eq(apiTokens.userId, user.id), eq(apiTokens.workspaceId, workspace.id)))
      .orderBy(apiTokens.createdAt)
    return c.json(rows)
  })

  /** Creates a token. `token` is returned only here; only its hash is stored. */
  .post('/', jsonBody(createBody), async (c) => {
    const { user, workspace } = c.var.auth
    const mine = and(eq(apiTokens.userId, user.id), eq(apiTokens.workspaceId, workspace.id))
    if ((await db.$count(apiTokens, mine)) >= MAX_TOKENS) {
      throw new ApiError(400, 'too_many_tokens', `You can have at most ${MAX_TOKENS} tokens. Revoke one first.`)
    }
    const token = API_TOKEN_PREFIX + randomBytes(32).toString('base64url')
    const [created] = await db
      .insert(apiTokens)
      .values({
        userId: user.id,
        workspaceId: workspace.id,
        name: c.req.valid('json').name,
        tokenHash: hashToken(token),
      })
      .returning(tokenColumns)
    return c.json({ ...created, token }, 201)
  })

  .delete('/:id', async (c) => {
    const { user, workspace } = c.var.auth
    const id = c.req.param('id')
    if (!z.uuid().safeParse(id).success) throw notFound('Token')
    const removed = await db
      .delete(apiTokens)
      .where(
        and(eq(apiTokens.id, id), eq(apiTokens.userId, user.id), eq(apiTokens.workspaceId, workspace.id)),
      )
      .returning({ id: apiTokens.id })
    if (removed.length === 0) throw notFound('Token')
    return c.body(null, 204)
  })
