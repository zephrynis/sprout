import { randomUUID } from 'node:crypto'
import { and, eq, ne } from 'drizzle-orm'
import { Hono } from 'hono'
import { z } from 'zod'
import { type AppEnv, requireAdmin } from '../auth.ts'
import { clientSecretColumns } from '../client-secrets.ts'
import { db } from '../db/client.ts'
import { oidcProviders, users } from '../db/schema.ts'
import { ApiError, jsonBody, notFound } from '../http.ts'
import { newRelease } from '../releases.ts'
import { getSettings, updateSettings } from '../settings.ts'
import { slugify } from './auth.ts'
import { callbackUrl, discover, issuerProblem } from './oidc.ts'

const settingsBody = z
  .object({ allowSignUp: z.boolean(), allowPasswordSignIn: z.boolean(), allowPublicProjects: z.boolean(), checkForReleases: z.boolean() })
  .partial()

const providerFields = {
  name: z.string().trim().min(1).max(60),
  issuer: z.string().trim().min(1).max(500),
  clientId: z.string().trim().min(1).max(500),
  clientSecret: z.string().min(1).max(2000),
  scopes: z
    .string()
    .trim()
    .max(500)
    .refine((value) => value.split(/\s+/).includes('openid'), 'must include "openid".'),
  enabled: z.boolean(),
  createAccounts: z.boolean(),
}
const createProviderBody = z.object({
  ...providerFields,
  scopes: providerFields.scopes.optional(),
  enabled: providerFields.enabled.optional(),
  createAccounts: providerFields.createAccounts.optional(),
})
const updateProviderBody = z.object(providerFields).partial()

const adminBody = z.object({ isAdmin: z.boolean() })

type Provider = typeof oidcProviders.$inferSelect

/** A provider as administrators see it. Fields are named one by one so a secret is never sent back. */
const providerBody = (c: Parameters<typeof callbackUrl>[0], provider: Provider) => ({
  id: provider.id,
  slug: provider.slug,
  name: provider.name,
  issuer: provider.issuer,
  clientId: provider.clientId,
  scopes: provider.scopes,
  enabled: provider.enabled,
  createAccounts: provider.createAccounts,
  createdAt: provider.createdAt,
  /** The address to register with the provider as the redirect URI. */
  callbackUrl: callbackUrl(c, provider.slug),
})

function checkIssuer(issuer: string) {
  const problem = issuerProblem(issuer)
  if (problem) throw new ApiError(400, 'invalid_request', `issuer: ${problem}`)
  return issuer.replace(/\/+$/, '')
}

async function findProvider(id: string) {
  const [provider] = z.uuid().safeParse(id).success
    ? await db.select().from(oidcProviders).where(eq(oidcProviders.id, id))
    : []
  if (!provider) throw notFound('Provider')
  return provider
}

/** With passwords off, people need some other way in. */
async function requireAnotherWayIn(exceptProviderId?: string) {
  if ((await getSettings()).allowPasswordSignIn) return
  const remaining = await db.$count(
    oidcProviders,
    and(eq(oidcProviders.enabled, true), exceptProviderId ? ne(oidcProviders.id, exceptProviderId) : undefined),
  )
  if (remaining === 0) {
    throw new ApiError(
      400,
      'no_sign_in_method',
      'This is the only way to sign in. Turn password sign-in back on first.',
    )
  }
}

/** Settings for the whole instance. Administrators only, and only from a browser session. */
export const adminRoutes = new Hono<AppEnv>()
  .use(requireAdmin)

  .get('/settings', async (c) => c.json(await getSettings()))

  .patch('/settings', jsonBody(settingsBody), async (c) => {
    const changes = c.req.valid('json')
    if (changes.allowPasswordSignIn === false) {
      const enabled = await db.$count(oidcProviders, eq(oidcProviders.enabled, true))
      if (enabled === 0) {
        throw new ApiError(
          400,
          'no_sign_in_method',
          'Set up a single sign-on provider before turning off password sign-in.',
        )
      }
    }
    return c.json(await updateSettings(changes))
  })

  /** The release that this installation can be updated to, or null. */
  .get('/release', async (c) => c.json({ release: await newRelease() }))

  .get('/providers', async (c) => {
    const rows = await db.select().from(oidcProviders).orderBy(oidcProviders.createdAt)
    return c.json(rows.map((row) => providerBody(c, row)))
  })

  .post('/providers', jsonBody(createProviderBody), async (c) => {
    const input = c.req.valid('json')
    const issuer = checkIssuer(input.issuer)

    // The slug goes in the callback address registered with the provider, so it is fixed from here on.
    const base = slugify(input.name).slice(0, 40)
    const taken = new Set((await db.select({ slug: oidcProviders.slug }).from(oidcProviders)).map((row) => row.slug))
    let slug = base
    for (let n = 2; taken.has(slug); n++) slug = `${base}-${n}`

    // Chosen here rather than by the database, because the encrypted secret is bound to it.
    const id = randomUUID()
    const [provider] = await db
      .insert(oidcProviders)
      .values({ ...input, ...clientSecretColumns(id, input.clientSecret), id, issuer, slug })
      .returning()
    return c.json(providerBody(c, provider), 201)
  })

  .patch('/providers/:id', jsonBody(updateProviderBody), async (c) => {
    const provider = await findProvider(c.req.param('id'))
    const changes = c.req.valid('json')
    if (changes.issuer !== undefined) changes.issuer = checkIssuer(changes.issuer)
    if (changes.enabled === false && provider.enabled) await requireAnotherWayIn(provider.id)
    if (Object.keys(changes).length === 0) return c.json(providerBody(c, provider))
    const [updated] = await db
      .update(oidcProviders)
      .set({
        ...changes,
        ...(changes.clientSecret === undefined ? {} : clientSecretColumns(provider.id, changes.clientSecret)),
      })
      .where(eq(oidcProviders.id, provider.id))
      .returning()
    return c.json(providerBody(c, updated))
  })

  /** Removing a provider also unlinks everyone's identity at it; their accounts stay. */
  .delete('/providers/:id', async (c) => {
    const provider = await findProvider(c.req.param('id'))
    if (provider.enabled) await requireAnotherWayIn(provider.id)
    await db.delete(oidcProviders).where(eq(oidcProviders.id, provider.id))
    return c.body(null, 204)
  })

  /** Checks that the provider's settings can be read from its issuer address. */
  .post('/providers/:id/test', async (c) => {
    const provider = await findProvider(c.req.param('id'))
    try {
      const discovery = await discover(provider.issuer, { fresh: true })
      return c.json({ ok: true, message: `Reached ${new URL(discovery.authorization_endpoint).host}.` })
    } catch (error) {
      return c.json({ ok: false, message: error instanceof Error ? error.message : 'The provider could not be reached.' })
    }
  })

  /** Every account on the instance, so administrators can be chosen. */
  .get('/users', async (c) => {
    const rows = await db
      .select({
        id: users.id,
        name: users.name,
        email: users.email,
        isAdmin: users.isAdmin,
        createdAt: users.createdAt,
      })
      .from(users)
      .orderBy(users.name, users.email)
    return c.json(rows)
  })

  .patch('/users/:id', jsonBody(adminBody), async (c) => {
    const id = c.req.param('id')
    // Nobody can remove their own access, which also guarantees there is always an administrator.
    if (id === c.var.auth.user.id) {
      throw new ApiError(400, 'invalid_request', 'You cannot change your own administrator access.')
    }
    const [updated] = z.uuid().safeParse(id).success
      ? await db
          .update(users)
          .set({ isAdmin: c.req.valid('json').isAdmin })
          .where(eq(users.id, id))
          .returning({
            id: users.id,
            name: users.name,
            email: users.email,
            isAdmin: users.isAdmin,
            createdAt: users.createdAt,
          })
      : []
    if (!updated) throw notFound('User')
    return c.json(updated)
  })
