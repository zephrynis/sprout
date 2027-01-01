/** Starting and stopping an agent's work on an issue. Browser sessions only: an API token must not start one. Connected apps go through `agents/app-starts.ts`. */
import { Hono } from 'hono'
import { z } from 'zod'
import { requireShownViewer } from '../agents/identity.ts'
import { previewFollowUp, showForPull, startFollowUp } from '../agents/follow-ups.ts'
import { agentName, modelName } from '../agents/programs.ts'
import { readLog } from '../agents/run-log.ts'
import { previewRun, settleUnclearPush, showForIssue, showProtection, showRun, showUnclearPush, startRun, stopRun } from '../agents/runs.ts'
import { type AppEnv, refuseGuests, requireSession } from '../auth.ts'
import { jsonBody } from '../http.ts'
import { LIMITS, countAttempt } from '../rate-limit.ts'

const wanted = {
  issueKey: z.string().min(1).max(50),
  /** Something to add for the agent. */
  note: z.string().trim().max(10_000).default(''),
}
/** Which program does the work, and with which model. Without a model the program chooses. */
const choice = { agent: agentName.default('claude'), model: modelName }
const previewBody = z.object({ ...wanted, agent: agentName.optional() })
const startBody = z.object({
  ...wanted,
  ...choice,
  /** The text that was shown, exactly. */
  input: z.string().min(1).max(200_000),
  /** Made anew for each press of the button. */
  requestId: z.uuid(),
  /** The accounts it would use, as the preview named them. */
  accounts: z.object({ agent: z.string().min(1).max(100), connectionId: z.uuid() }),
  /** Whether the preview said that another agent reviews its drafts with these accounts. */
  reviewsDrafts: z.boolean().default(false),
})

const followUpBody = z.object({
  ...choice,
  pullRequestId: z.uuid(),
  note: wanted.note,
  /** The parts of the preview that are not to be sent. */
  leftOut: z.array(z.string().min(1).max(500)).max(2000).default([]),
  /** Whether the preview said that the pull request becomes a draft again. */
  returnsToDraft: z.boolean(),
  ...{ input: startBody.shape.input, requestId: startBody.shape.requestId, accounts: startBody.shape.accounts },
})

const cursor = z.coerce.number().int().min(0).max(2_147_483_647).catch(0)

const settleBody = z.object({
  /** Which push, as shown. */
  id: z.uuid(),
  isOurs: z.boolean(),
  /** Where each branch was as shown, exactly. Null: there was none. */
  branches: z.array(z.object({ name: z.string().min(1).max(200), commit: z.string().max(64).nullable() })).min(1).max(50),
})

/** Mounted at `/agents/runs`. */
export const agentRunRoutes = new Hono<AppEnv>()
  .use(async (c, next) => {
    requireSession(c.var.auth)
    await next()
  })
  .use(refuseGuests)
  .use(requireShownViewer)

  /** What an issue's page shows about agents. */
  .get('/', async (c) => c.json(await showForIssue(c.var.auth, c.req.query('issueKey') ?? '')))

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

  /** What a pull request's page shows about agents. */
  .get('/follow-up', async (c) => c.json(await showForPull(c.var.auth, c.req.query('pullRequestId') ?? '')))

  /** What an agent that is sent back to a pull request would be told. Starts nothing. */
  .post('/follow-up/preview', jsonBody(z.object({ pullRequestId: z.uuid(), agent: agentName.optional() })), async (c) => {
    countAttempt(c, LIMITS.agentRunPerUser, c.var.auth.user.id)
    const { pullRequestId, agent } = c.req.valid('json')
    return c.json(await previewFollowUp(c.var.auth, pullRequestId, agent))
  })

  .post('/follow-up', jsonBody(followUpBody), async (c) => {
    countAttempt(c, LIMITS.agentRunPerUser, c.var.auth.user.id)
    const run = await startFollowUp(c.var.auth, c.req.valid('json'))
    return c.json(await showRun(c.var.auth, run.id), 201)
  })

  .get('/:id', async (c) => c.json(await showRun(c.var.auth, c.req.param('id'))))

  /** Only for people who can read the code it may quote. `after`: the last entry the page has. */
  .get('/:id/log', async (c) => c.json(await readLog(c.var.auth, c.req.param('id'), cursor.parse(c.req.query('after') ?? 0))))

  .get('/:id/protection', async (c) => {
    countAttempt(c, LIMITS.agentProtectionPerUser, c.var.auth.user.id)
    return c.json(await showProtection(c.var.auth, c.req.param('id')))
  })

  /** Asks the code host, as the person who looks. */
  .get('/:id/unclear-push', async (c) => {
    countAttempt(c, LIMITS.agentRunPerUser, c.var.auth.user.id)
    return c.json(await showUnclearPush(c.var.auth, c.req.param('id')))
  })

  .post('/:id/unclear-push', jsonBody(settleBody), async (c) => {
    countAttempt(c, LIMITS.agentRunPerUser, c.var.auth.user.id)
    await settleUnclearPush(c.var.auth, c.req.param('id'), c.req.valid('json'))
    return c.json(await showRun(c.var.auth, c.req.param('id')))
  })

  .post('/:id/stop', async (c) => {
    await stopRun(c.var.auth, c.req.param('id'))
    return c.json(await showRun(c.var.auth, c.req.param('id')))
  })
