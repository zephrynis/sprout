/** Asking an agent to review a pull request. Browser sessions only. Stopping one is the same as for any run. */
import { Hono } from 'hono'
import { z } from 'zod'
import { requireShownViewer } from '../agents/identity.ts'
import { agentName, modelName } from '../agents/programs.ts'
import { previewReview, showForPull, startReview } from '../agents/reviews.ts'
import { showRun } from '../agents/runs.ts'
import { type AppEnv, refuseGuests, requireSession } from '../auth.ts'
import { jsonBody } from '../http.ts'
import { LIMITS, countAttempt } from '../rate-limit.ts'

const previewBody = z.object({ pullRequestId: z.uuid(), agent: agentName.optional() })
const startBody = z.object({
  pullRequestId: z.uuid(),
  /** Which program reviews, and with which model. Without a model the program chooses. */
  ...{ agent: agentName.default('claude'), model: modelName },
  /** Made anew for each press of the button. */
  requestId: z.uuid(),
  /** The accounts it would use, as the preview named them. */
  accounts: z.object({ agent: z.string().min(1).max(100), connectionId: z.uuid() }),
})

/** Mounted at `/agents/reviews`. */
export const agentReviewRoutes = new Hono<AppEnv>()
  .use(async (c, next) => {
    requireSession(c.var.auth)
    await next()
  })
  .use(refuseGuests)
  .use(requireShownViewer)

  /** What a pull request's page shows about its reviews by agents. */
  .get('/', async (c) => c.json(await showForPull(c.var.auth, c.req.query('pullRequestId') ?? '')))

  /** Whose accounts it would use. Starts nothing. */
  .post('/preview', jsonBody(previewBody), async (c) => {
    countAttempt(c, LIMITS.agentRunPerUser, c.var.auth.user.id)
    const { pullRequestId, agent } = c.req.valid('json')
    return c.json(await previewReview(c.var.auth, pullRequestId, agent))
  })

  .post('/', jsonBody(startBody), async (c) => {
    countAttempt(c, LIMITS.agentRunPerUser, c.var.auth.user.id)
    const run = await startReview(c.var.auth, c.req.valid('json'))
    return c.json(await showRun(c.var.auth, run.id), 201)
  })
