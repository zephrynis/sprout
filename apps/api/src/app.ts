import { Hono } from 'hono'
import { cors } from 'hono/cors'
import { csrf } from 'hono/csrf'
import { HTTPException } from 'hono/http-exception'
import { checkShownViewer } from './agents/identity.ts'
import { type AppEnv, requireAuth } from './auth.ts'
import { ApiError, errorBody } from './http.ts'
import { mcpRoutes } from './mcp.ts'
import { adminRoutes } from './routes/admin.ts'
import { aiRoutes } from './routes/ai.ts'
import { accountRoutes, userRoutes } from './routes/account.ts'
import { agentAccountRoutes } from './routes/agent-accounts.ts'
import { agentRunRoutes } from './routes/agent-runs.ts'
import { agentReviewRoutes } from './routes/agent-reviews.ts'
import { agentRoutes } from './routes/agents.ts'
import { authRoutes } from './routes/auth.ts'
import { authorizeRoutes, connectRoutes } from './routes/connect.ts'
import { connectionRoutes } from './routes/connections.ts'
import { createAppRoutes, installationRoutes } from './routes/github-app.ts'
import { identityRoutes } from './routes/identities.ts'
import { integrationRoutes } from './routes/integrations.ts'
import { issueRoutes } from './routes/issues.ts'
import { notificationRoutes } from './routes/notifications.ts'
import { oauthPublicRoutes, oauthSessionRoutes, wellKnownRoutes } from './routes/oauth.ts'
import { projectRoutes } from './routes/projects.ts'
import { publicRoutes } from './routes/public.ts'
import { referenceRoutes } from './routes/reference.ts'
import { syncRoutes } from './routes/sync.ts'
import { pullRequestRoutes } from './routes/pull-requests.ts'
import { chooseRepositoryRoutes, repositoryRoutes } from './routes/repositories.ts'
import { statusRoutes } from './routes/statuses.ts'
import { teamRoutes } from './routes/teams.ts'
import { tokenRoutes } from './routes/tokens.ts'
import { webhookRoutes } from './routes/webhooks.ts'
import { workspaceRoutes } from './routes/workspace.ts'
import { tellVersion } from './sync/heads.ts'

const signedIn = new Hono<AppEnv>()
  .use(requireAuth)
  .use(checkShownViewer)
  .use(tellVersion)
  .route('/sync', syncRoutes)
  .route('/teams', teamRoutes)
  .route('/issues', issueRoutes)
  .route('/notifications', notificationRoutes)
  .route('/projects', projectRoutes)
  .route('/statuses', statusRoutes)
  .route('/tokens', tokenRoutes)
  .route('/account/identities', identityRoutes)
  .route('/account/agents', agentAccountRoutes)
  .route('/account', accountRoutes)
  .route('/users', userRoutes)
  .route('/connections/setup', installationRoutes)
  .route('/connections', authorizeRoutes)
  .route('/connections', connectionRoutes)
  .route('/connections', chooseRepositoryRoutes)
  .route('/repositories', repositoryRoutes)
  .route('/pull-requests', pullRequestRoutes)
  // Before the settings, which only owners may use.
  .route('/agents/runs', agentRunRoutes)
  .route('/agents/reviews', agentReviewRoutes)
  .route('/agents', agentRoutes)
  .route('/ai', aiRoutes)
  .route('/admin/integrations', createAppRoutes)
  .route('/admin/integrations', integrationRoutes)
  .route('/admin', adminRoutes)
  .route('/oauth', oauthSessionRoutes)
  .route('/', workspaceRoutes)
  .route('/', referenceRoutes)

/**
 * Lets apps that run in a browser (web-based MCP clients) call the endpoints meant for apps.
 * These never read the session cookie, so opening them to other sites exposes nothing.
 */
const forApps = cors({
  origin: '*',
  allowHeaders: ['Authorization', 'Content-Type', 'Mcp-Protocol-Version', 'Mcp-Method', 'Mcp-Name', 'Mcp-Session-Id', 'Last-Event-ID'],
  exposeHeaders: ['WWW-Authenticate', 'Mcp-Session-Id'],
  maxAge: 86400,
})

export const app = new Hono()
  .use('/.well-known/*', forApps)
  .use('/api/oauth/register', forApps)
  .use('/api/oauth/token', forApps)
  .use('/api/oauth/revoke', forApps)
  .use('/api/mcp', forApps)
  .route('/.well-known', wellKnownRoutes)
  // Before the CSRF check: apps post forms here from outside a browser, and no cookie is read.
  .route('/api/oauth', oauthPublicRoutes)
  // Likewise: outside services post events here, each signed with a secret.
  .route('/api/webhooks', webhookRoutes)
  // Rejects cross-site form posts. JSON requests from other sites are already
  // blocked by the browser, since this API sends no CORS headers for the rest.
  .use(csrf())
  .get('/api/health', (c) => c.json({ ok: true }))
  .route('/api/auth', authRoutes)
  .route('/api/connect', connectRoutes)
  .route('/api/public', publicRoutes)
  .route('/api/mcp', mcpRoutes(signedIn))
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
