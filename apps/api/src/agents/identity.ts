/**
 * Who a page showed, so that nobody confirms something as someone else. A tab can outlive its session:
 * what is pressed there then comes with the cookie of whoever signed in after that. What a page sends is
 * only ever compared with who is really signed in, and never gives anyone a permission.
 */
import type { MiddlewareHandler } from 'hono'
import type { AppEnv, Auth } from '../auth.ts'
import type { agentAccounts } from '../db/schema.ts'
import { ApiError } from '../http.ts'

export const VIEWER_HEADER = 'X-Sprout-Viewer'

/** The person and the workspace they are in, because someone can switch that in another tab, too. */
export const viewerOf = (auth: Auth) => `${auth.user.id}.${auth.workspace.id}`

export const viewerChanged = () =>
  new ApiError(
    409,
    'viewer_changed',
    'Since this page was opened, someone else has signed in to Sprout in this browser, or another workspace was opened. Nothing was done. Reload the page first.',
  )

/** For every route: a request that says whom the page shows is refused if someone else is signed in. */
export const checkShownViewer: MiddlewareHandler<AppEnv> = async (c, next) => {
  const shown = c.req.header(VIEWER_HEADER)
  if (shown && shown !== viewerOf(c.var.auth)) throw viewerChanged()
  await next()
}

/**
 * For all routes about agents and for sync: every request has to say whom the page shows. Also one that only reads,
 * because a page adds what is new in a log to what it has, which must not be someone else's.
 */
export const requireShownViewer: MiddlewareHandler<AppEnv> = async (c, next) => {
  if (!c.req.header(VIEWER_HEADER)) throw new ApiError(400, 'invalid_request', `${VIEWER_HEADER}: Required`)
  await next()
}

/** Whose sign-in to Claude Code it is, and how often that has changed. See `revision` in the schema. */
export const claudeRevision = (userId: string, account: Pick<typeof agentAccounts.$inferSelect, 'revision'> | null | undefined) =>
  `${userId}.${account?.revision ?? 0}`
