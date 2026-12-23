/** Pull requests of the repositories a workspace shows. Every member can read them. */
import { and, eq } from 'drizzle-orm'
import { type Context, Hono } from 'hono'
import { z } from 'zod'
import { type AppEnv, requireSession } from '../auth.ts'
import { ProviderError } from '../connections/client.ts'
import { db } from '../db/client.ts'
import { issues, pullRequestReviewed } from '../db/schema.ts'
import { ApiError, jsonBody, notFound } from '../http.ts'
import { linkIssue, unlinkIssue } from '../pulls/links.ts'
import {
  PULL_STATES,
  findByUrl,
  findPull,
  listPulls,
  readChecks,
  readConversation,
  readFile,
  readingFailed,
  showFiles,
  showPull,
} from '../pulls/reading.ts'
import { syncPullRequest } from '../pulls/sync.ts'
import { LIMITS, countAttempt } from '../rate-limit.ts'

const listQuery = z.object({
  view: z.enum(['review', 'created', 'all']).default('all'),
  state: z
    .string()
    .transform((value) => value.split(','))
    .pipe(z.array(z.enum(PULL_STATES)).min(1))
    .default(['draft', 'open']),
  repositoryId: z.uuid().optional(),
})

const reviewedBody = z.object({
  path: z.string().min(1).max(4096),
  /** Says which changes were reviewed, so that a later push clears the mark. */
  hash: z.string().regex(/^[0-9a-f]{32}$/),
  reviewed: z.boolean(),
})

/** Reads from the host on someone's behalf, which costs the workspace's connection a request. */
const countRead = (c: Context<AppEnv>) => countAttempt(c, LIMITS.readPullRequestPerUser, c.var.auth.user.id)

async function findIssue(c: Context<AppEnv>, key: string) {
  const [issue] = await db
    .select({ id: issues.id })
    .from(issues)
    .where(and(eq(issues.workspaceId, c.var.auth.workspace.id), eq(issues.key, key.toUpperCase())))
  if (!issue) throw notFound('Issue')
  return issue
}

export const pullRequestRoutes = new Hono<AppEnv>()
  .get('/', async (c) => {
    const query = listQuery.safeParse(c.req.query())
    if (!query.success) throw new ApiError(400, 'invalid_request', `${query.error.issues[0].path.join('.')}: ${query.error.issues[0].message}`)
    return c.json(await listPulls(c.var.auth, { ...query.data, states: query.data.state }))
  })

  /** The one at an address of the host, for opening it by pasting that. */
  .get('/find', async (c) => {
    const found = await findByUrl(c.var.auth, c.req.query('url') ?? '')
    if (!found) throw notFound('Pull request')
    return c.json(found)
  })

  .get('/:id', async (c) => {
    const found = await findPull(c.var.auth, c.req.param('id'))
    if (found.pull.syncedAt) return c.json(await showPull(found))
    // Finished ones are only read in full once someone opens them. What is known already will do if that fails.
    countRead(c)
    const pull = await syncPullRequest(found.repository, found.pull.number).catch((error: unknown) => {
      if (!(error instanceof ProviderError)) throw error
      return null
    })
    return c.json(await showPull(pull ? { ...found, pull } : found))
  })

  /** Reads it again now, rather than when the host next says that it changed. */
  .post('/:id/sync', async (c) => {
    const found = await findPull(c.var.auth, c.req.param('id'))
    countRead(c)
    const pull = await syncPullRequest(found.repository, found.pull.number).catch(readingFailed)
    if (!pull) throw notFound('Pull request')
    return c.json(await showPull({ ...found, pull }))
  })

  .get('/:id/conversation', async (c) => {
    const found = await findPull(c.var.auth, c.req.param('id'))
    countRead(c)
    return c.json(await readConversation(found).catch(readingFailed))
  })

  .get('/:id/checks', async (c) => {
    const found = await findPull(c.var.auth, c.req.param('id'))
    countRead(c)
    return c.json(await readChecks(found).catch(readingFailed))
  })

  .get('/:id/files', async (c) => {
    const found = await findPull(c.var.auth, c.req.param('id'))
    countRead(c)
    return c.json(await showFiles(found, c.var.auth.user.id).catch(readingFailed))
  })

  /** A whole file, for showing more around a change. */
  .get('/:id/files/contents', async (c) => {
    const found = await findPull(c.var.auth, c.req.param('id'))
    countRead(c)
    const contents = await readFile(found, c.req.query('path') ?? '', c.req.query('sha') ?? '').catch(readingFailed)
    return c.json({ contents })
  })

  .put('/:id/reviewed', jsonBody(reviewedBody), async (c) => {
    requireSession(c.var.auth)
    const { pull } = await findPull(c.var.auth, c.req.param('id'))
    const { path, hash, reviewed } = c.req.valid('json')
    const userId = c.var.auth.user.id
    if (reviewed) {
      await db
        .insert(pullRequestReviewed)
        .values({ userId, pullRequestId: pull.id, path, patchHash: hash })
        .onConflictDoUpdate({
          target: [pullRequestReviewed.userId, pullRequestReviewed.pullRequestId, pullRequestReviewed.path],
          set: { patchHash: hash },
        })
    } else {
      await db
        .delete(pullRequestReviewed)
        .where(and(eq(pullRequestReviewed.userId, userId), eq(pullRequestReviewed.pullRequestId, pull.id), eq(pullRequestReviewed.path, path)))
    }
    return c.body(null, 204)
  })

  .put('/:id/issues/:key', async (c) => {
    const found = await findPull(c.var.auth, c.req.param('id'))
    await linkIssue(found.pull.id, (await findIssue(c, c.req.param('key'))).id)
    return c.json(await showPull(found))
  })

  .delete('/:id/issues/:key', async (c) => {
    const found = await findPull(c.var.auth, c.req.param('id'))
    if (!(await unlinkIssue(found.pull.id, (await findIssue(c, c.req.param('key'))).id))) throw notFound('Link')
    return c.json(await showPull(found))
  })
