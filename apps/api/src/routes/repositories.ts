/** The repositories whose pull requests a workspace shows. Members can look, but not guests; owners choose. */
import { randomBytes } from 'node:crypto'
import { eq } from 'drizzle-orm'
import { type Context, Hono } from 'hono'
import { z } from 'zod'
import { type AppEnv, refuseGuests, requireSession } from '../auth.ts'
import { requireKey, sealRepository } from '../connections/credentials.ts'
import { returnOrigin } from '../connections/oauth.ts'
import { findProvider } from '../connections/registry.ts'
import { managedConnection, requireManager } from '../connections/service.ts'
import { db } from '../db/client.ts'
import { repositories } from '../db/schema.ts'
import { ApiError, jsonBody, notFound } from '../http.ts'
import { readAsActor } from '../pulls/acting.ts'
import { WHOLE, enqueue } from '../pulls/queue.ts'
import { chooseRepositories, findRepository, listShown } from '../pulls/repositories.ts'
import { LIMITS, countAttempt } from '../rate-limit.ts'

const chooseBody = z.object({
  /** The host's ids of every repository to show. Leaving one out hides it. */
  repositoryIds: z.array(z.string().regex(/^\d{1,20}$/)).max(500),
})

/** GitLab's signing token. Hosts that take a secret of ours need nothing. */
const webhookBodyIn = z.object({ secret: z.string().trim().max(500).optional() })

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
  .use(refuseGuests)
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

  /** The branches a pull request can be opened between, as the person themselves sees them. */
  .get('/:id/branches', async (c) => {
    requireSession(c.var.auth)
    const { repository, integration } = await findRepository(c.var.auth, c.req.param('id'))
    countAttempt(c, LIMITS.readPullRequestPerUser, c.var.auth.user.id)
    const code = findProvider(integration.provider).code!
    const list = await readAsActor(c.var.auth, integration, repository, async (actor) => {
      // Makes sure that it is still the same repository and not another that took its name.
      const { defaultBranch } = await code.repository(actor, repository)
      // Whose name a pull request opened between them will carry, to be shown and sent back.
      const account = { connectionId: actor.connection.id, name: actor.account.name }
      return { defaultBranch, ...(await code.branches(actor, repository)), account }
    })
    return c.json(list)
  })

  /** What an owner needs to have the host report changes at once. The secret is not part of it. */
  .get('/:id/webhook', async (c) => {
    requireManager(c.var.auth, 'workspace')
    return c.json(webhookBody(c, await findRepository(c.var.auth, c.req.param('id'))))
  })

  /** Stores the host's secret, or makes one, which is shown this once. */
  .put('/:id/webhook', jsonBody(webhookBodyIn), async (c) => {
    requireManager(c.var.auth, 'workspace')
    requireKey()
    const found = await findRepository(c.var.auth, c.req.param('id'))
    const webhook = findProvider(found.integration.provider).webhook
    if (!webhook || webhook.secret === 'app') throw new ApiError(400, 'invalid_request', 'Its app already reports changes.')
    const { secret: given } = c.req.valid('json')
    if (webhook.secret === 'theirs' && !webhook.secretPattern!.test(given ?? '')) {
      throw new ApiError(400, 'invalid_request', `Paste the signing token ${found.integration.name} shows. It starts with whsec_.`)
    }
    const secret = webhook.secret === 'theirs' ? given! : randomBytes(32).toString('hex')
    const [repository] = await db
      .update(repositories)
      .set({ secrets: sealRepository(found.repository.id, { webhookSecret: secret }) })
      .where(eq(repositories.id, found.repository.id))
      .returning()
    if (!repository) throw notFound('Repository')
    return c.json({ ...webhookBody(c, { ...found, repository }), ...(webhook.secret === 'ours' ? { newSecret: secret } : {}) })
  })

function webhookBody(c: Context, { repository, integration }: Awaited<ReturnType<typeof findRepository>>) {
  const webhook = findProvider(integration.provider).webhook
  const origin = returnOrigin(c)
  return {
    kind: webhook?.secret ?? null,
    /** Null until Sprout knows its own address. */
    url: origin && webhook && webhook.secret !== 'app' ? `${origin}/api/webhooks/repositories/${repository.id}` : null,
    /** Where to set it up. */
    settingsUrl: repository.url && (integration.provider === 'gitlab' ? `${repository.url}/-/hooks` : `${repository.url}/settings/hooks`),
    events: webhook?.events ?? [],
    hasSecret: repository.secrets !== null,
    lastEventAt: repository.lastEventAt,
  }
}
