/** The repositories whose pull requests a workspace shows. Members can look; owners choose. */
import { eq } from 'drizzle-orm'
import { Hono } from 'hono'
import { z } from 'zod'
import type { AppEnv } from '../auth.ts'
import { requireKey } from '../connections/credentials.ts'
import { managedConnection, requireManager } from '../connections/service.ts'
import { db } from '../db/client.ts'
import { repositories } from '../db/schema.ts'
import { jsonBody } from '../http.ts'
import { WHOLE, enqueue } from '../pulls/queue.ts'
import { chooseRepositories, findRepository, listShown } from '../pulls/repositories.ts'
import { LIMITS, countAttempt } from '../rate-limit.ts'

const chooseBody = z.object({
  /** The host's ids of every repository to show. Leaving one out hides it. */
  repositoryIds: z.array(z.string().regex(/^\d{1,20}$/)).max(500),
})

/** Mounted at `/connections`, beside the rest of them. */
export const chooseRepositoryRoutes = new Hono<AppEnv>().put('/:id/repositories', jsonBody(chooseBody), async (c) => {
  const loaded = await managedConnection(c.var.auth, c.req.param('id'))
  requireKey()
  countAttempt(c, LIMITS.testConnectionPerUser, c.var.auth.user.id)
  await chooseRepositories(c.var.auth, loaded, [...new Set(c.req.valid('json').repositoryIds)])
  return c.json(await listShown(c.var.auth))
})

/** Mounted at `/repositories`. */
export const repositoryRoutes = new Hono<AppEnv>()
  .get('/', async (c) => c.json(await listShown(c.var.auth)))

  /** Reads its list again as soon as possible, rather than when it is next due. */
  .post('/:id/sync', async (c) => {
    requireManager(c.var.auth, 'workspace')
    const { repository } = await findRepository(c.var.auth, c.req.param('id'))
    countAttempt(c, LIMITS.testConnectionPerUser, c.var.auth.user.id)
    // Without its mark the host cannot answer that nothing has changed.
    await db.update(repositories).set({ etag: null }).where(eq(repositories.id, repository.id))
    await enqueue(db, repository.id, [WHOLE])
    return c.body(null, 202)
  })
