/** Starting and stopping an agent's work on an issue. Browser sessions only: an API token must not start one. */
import { Hono } from 'hono'
import { z } from 'zod'
import { previewRun, showRun, startRun, stopRun } from '../agents/runs.ts'
import { type AppEnv, requireSession } from '../auth.ts'
import { jsonBody } from '../http.ts'
import { LIMITS, countAttempt } from '../rate-limit.ts'

const wanted = {
  issueKey: z.string().min(1).max(50),
  repositoryId: z.uuid(),
  /** Something to add for the agent. */
  note: z.string().trim().max(10_000).default(''),
}
const previewBody = z.object(wanted)
const startBody = z.object({
  ...wanted,
  /** The text that was shown, exactly. */
  input: z.string().min(1).max(200_000),
  /** Made anew for each press of the button. */
  requestId: z.uuid(),
})

/** Mounted at `/agents/runs`. */
export const agentRunRoutes = new Hono<AppEnv>()
  .use(async (c, next) => {
    requireSession(c.var.auth)
    await next()
  })

  /** What the agent would be sent. Starts nothing. */
  .post('/preview', jsonBody(previewBody), async (c) => {
    countAttempt(c, LIMITS.agentRunPerUser, c.var.auth.user.id)
    return c.json(await previewRun(c.var.auth, c.req.valid('json')))
  })

  .post('/', jsonBody(startBody), async (c) => {
    countAttempt(c, LIMITS.agentRunPerUser, c.var.auth.user.id)
    const run = await startRun(c.var.auth, c.req.valid('json'))
    return c.json(await showRun(c.var.auth, run.id), 201)
  })

  .get('/:id', async (c) => c.json(await showRun(c.var.auth, c.req.param('id'))))

  .post('/:id/stop', async (c) => {
    await stopRun(c.var.auth, c.req.param('id'))
    return c.json(await showRun(c.var.auth, c.req.param('id')))
  })
