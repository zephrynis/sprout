/**
 * The single sign-on providers someone can sign in with, on their connected accounts page.
 *
 * These prove who a person is. Access to their data at an outside service is a connection,
 * which is separate: see `connections.ts`.
 */
import { and, eq } from 'drizzle-orm'
import { Hono } from 'hono'
import { z } from 'zod'
import { type AppEnv, requireSession } from '../auth.ts'
import { db } from '../db/client.ts'
import { oidcProviders, userIdentities, users } from '../db/schema.ts'
import { ApiError, jsonBody, notFound } from '../http.ts'
import { LIMITS, addressOf, countAttempt } from '../rate-limit.ts'
import { getSettings } from '../settings.ts'
import { beginLogin, enabledProvider } from './oidc.ts'

const linkBody = z.object({ provider: z.string().min(1).max(200) })

export const identityRoutes = new Hono<AppEnv>()
  .use(async (c, next) => {
    requireSession(c.var.auth)
    await next()
  })

  /** The providers linked to this account, and those that could be. */
  .get('/', async (c) => {
    const [identities, providers] = await Promise.all([
      db
        .select({
          id: userIdentities.id,
          provider: oidcProviders.slug,
          name: oidcProviders.name,
          /** False when an administrator has turned the provider off, so it cannot be used for now. */
          enabled: oidcProviders.enabled,
          createdAt: userIdentities.createdAt,
        })
        .from(userIdentities)
        .innerJoin(oidcProviders, eq(oidcProviders.id, userIdentities.providerId))
        .where(eq(userIdentities.userId, c.var.auth.user.id))
        .orderBy(userIdentities.createdAt),
      db
        .select({ slug: oidcProviders.slug, name: oidcProviders.name })
        .from(oidcProviders)
        .where(eq(oidcProviders.enabled, true))
        .orderBy(oidcProviders.createdAt),
    ])
    const linked = new Set(identities.map((identity) => identity.provider))
    return c.json({ identities, available: providers.filter((provider) => !linked.has(provider.slug)) })
  })

  /** Starts linking a provider. Answers with the address to send the browser to. */
  .post('/link', jsonBody(linkBody), async (c) => {
    countAttempt(c, LIMITS.ssoStartPerAddress, addressOf(c))
    const provider = await enabledProvider(c.req.valid('json').provider)
    if (!provider) throw notFound('Provider')
    try {
      return c.json({ redirectTo: await beginLogin(c, provider, { linkUserId: c.var.auth.user.id }) })
    } catch (error) {
      console.error(`OIDC provider "${provider.slug}":`, error instanceof Error ? error.message : error)
      throw new ApiError(502, 'provider_unavailable', `${provider.name} cannot be reached right now.`)
    }
  })

  /** Unlinks a provider, unless it is the only way this person can sign in. */
  .delete('/:id', async (c) => {
    const id = c.req.param('id')
    const userId = c.var.auth.user.id
    const { allowPasswordSignIn } = await getSettings()
    await db.transaction(async (tx) => {
      // Locked, so unlinking two providers at the same moment cannot remove both.
      const [user] = await tx
        .select({ passwordHash: users.passwordHash, isAdmin: users.isAdmin })
        .from(users)
        .where(eq(users.id, userId))
        .for('update')
      const identities = await tx
        .select({ id: userIdentities.id, enabled: oidcProviders.enabled })
        .from(userIdentities)
        .innerJoin(oidcProviders, eq(oidcProviders.id, userIdentities.providerId))
        .where(eq(userIdentities.userId, userId))
      const identity = identities.find((candidate) => candidate.id === id)
      if (!identity) throw notFound('Linked sign-in')

      // Administrators can use their password even when password sign-in is off.
      const canUsePassword = user.passwordHash !== null && (allowPasswordSignIn || user.isAdmin)
      const another = identities.some((candidate) => candidate.id !== id && candidate.enabled)
      if (identity.enabled && !canUsePassword && !another) {
        throw new ApiError(
          400,
          'last_sign_in_method',
          allowPasswordSignIn
            ? 'This is your only way to sign in. Set a password first.'
            : 'This is your only way to sign in. Link another provider first.',
        )
      }
      await tx.delete(userIdentities).where(and(eq(userIdentities.id, id), eq(userIdentities.userId, userId)))
    })
    return c.body(null, 204)
  })
