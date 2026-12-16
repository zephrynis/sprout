import { Hono } from 'hono'
import { csrf } from 'hono/csrf'
import { HTTPException } from 'hono/http-exception'
import { type AppEnv, requireAuth } from './auth.ts'
import { ApiError, errorBody } from './http.ts'
import { authRoutes } from './routes/auth.ts'
import { issueRoutes } from './routes/issues.ts'
import { notificationRoutes } from './routes/notifications.ts'
import { referenceRoutes } from './routes/reference.ts'
import { teamRoutes } from './routes/teams.ts'
import { workspaceRoutes } from './routes/workspace.ts'

const signedIn = new Hono<AppEnv>()
  .use(requireAuth)
  .route('/teams', teamRoutes)
  .route('/issues', issueRoutes)
  .route('/notifications', notificationRoutes)
  .route('/', workspaceRoutes)
  .route('/', referenceRoutes)

export const app = new Hono()
  // Rejects cross-site form posts. JSON requests from other sites are already
  // blocked by the browser, since this API sends no CORS headers.
  .use(csrf())
  .get('/api/health', (c) => c.json({ ok: true }))
  .route('/api/auth', authRoutes)
  .route('/api', signedIn)
  .notFound((c) => c.json(errorBody('not_found', 'No such endpoint.'), 404))
  .onError((error, c) => {
    if (error instanceof ApiError) return c.json(errorBody(error.code, error.message), error.status)
    // Raised by Hono itself, e.g. for a request body that is not valid JSON.
    if (error instanceof HTTPException) {
      // 403 here comes from the CSRF check above.
      if (error.status === 403) {
        return c.json(errorBody('forbidden', 'Cross-site request blocked.'), 403)
      }
      return c.json(errorBody('invalid_request', error.message || 'Bad request.'), error.status)
    }
    console.error(error)
    return c.json(errorBody('internal_error', 'Something went wrong on the server.'), 500)
  })
