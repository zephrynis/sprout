/** What web apps keep their copy of a workspace with. See docs/sync.md. */
import { type Context, Hono } from 'hono'
import { stream } from 'hono/streaming'
import { z } from 'zod'
import { VIEWER_HEADER, requireShownViewer, viewerChanged, viewerOf } from '../agents/identity.ts'
import { type AppEnv, type Auth, requireSession } from '../auth.ts'
import { ApiError } from '../http.ts'
import { type Point, RESET, readAll, readChange, snapshot } from '../sync/changes.ts'
import { type Person, SYNC_SCHEMA } from '../sync/entities.ts'
import { type Message, hasTooManyStreams, isClosing, watch } from '../sync/hub.ts'

const pointQuery = z.object({
  since: z.coerce.number().int().min(0).max(Number.MAX_SAFE_INTEGER),
  epoch: z.uuid(),
  schema: z.coerce.number().int(),
})

/** Null if the copy has rows of another shape. */
function readPoint(c: Context<AppEnv>): Point | null {
  const query = pointQuery.safeParse(c.req.query())
  if (!query.success) throw new ApiError(400, 'invalid_request', `${query.error.issues[0].path.join('.')}: ${query.error.issues[0].message}`)
  const { since, epoch, schema } = query.data
  return schema === SYNC_SCHEMA ? { version: since, epoch } : null
}

const toPerson = ({ user, workspace }: Auth): Person => ({ userId: user.id, workspaceId: workspace.id })

/** Nothing if they left the workspace since the request came in. */
function orGone<T>(answer: T | null): T {
  if (answer === null) throw viewerChanged()
  return answer
}

const asText = ({ event, data }: Message) => `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`

/** Mounted at `/sync`. */
export const syncRoutes = new Hono<AppEnv>()
  .use(async (c, next) => {
    requireSession(c.var.auth)
    c.header('Cache-Control', 'no-store')
    await next()
  })

  .get('/bootstrap', requireShownViewer, async (c) => c.json(orGone(await snapshot((tx) => readAll(tx, toPerson(c.var.auth))))))

  .get('/changes', requireShownViewer, async (c) => {
    const point = readPoint(c)
    return c.json(point ? orGone(await snapshot((tx) => readChange(tx, toPerson(c.var.auth), point))) : RESET)
  })

  /** An `EventSource` cannot send headers, so the address says whom the page shows. */
  .get('/stream', async (c) => {
    const { auth } = c.var
    const sessionId = requireSession(auth)
    const shown = c.req.query('viewer')
    if (!shown) throw new ApiError(400, 'invalid_request', `viewer: Required, as in ${VIEWER_HEADER}`)
    if (shown !== viewerOf(auth)) throw viewerChanged()
    // Asked over a connection from before, and would keep the process from ending.
    if (isClosing()) throw new ApiError(503, 'unavailable', 'Sprout is restarting. Try again shortly.')
    if (hasTooManyStreams(auth.user.id)) throw new ApiError(429, 'rate_limited', 'Sprout is open too many times. Close some tabs first.')
    const point = readPoint(c)
    c.header('Content-Type', 'text/event-stream')
    c.header('Cache-Control', 'no-cache, no-transform')
    c.header('X-Accel-Buffering', 'no')
    return stream(c, async (out) => {
      const send = async (message: Message) => void (await out.write(asText(message)))
      if (!point) return send({ event: 'reset', data: RESET })
      await new Promise<void>((resolve) => out.onAbort(watch(toPerson(auth), sessionId, point, send, resolve)))
    })
  })
