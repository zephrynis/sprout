/** The model a workspace writes guides with. Its owners only, and only from a browser session. */
import { randomUUID } from 'node:crypto'
import { eq } from 'drizzle-orm'
import { Hono } from 'hono'
import { z } from 'zod'
import { requireShownViewer } from '../agents/identity.ts'
import { connectionOf, usedToday } from '../ai/guides.ts'
import { type AiConnection, ModelError, anthropic, readBaseUrl, tryModel } from '../ai/model.ts'
import { type AppEnv, type Auth, requireOwner, requireSession } from '../auth.ts'
import { ProviderError } from '../connections/client.ts'
import { integrationsEnabled, openAiKey, requireKey, sealAiKey } from '../connections/credentials.ts'
import { db } from '../db/client.ts'
import { aiConnections, pullRequestGuides } from '../db/schema.ts'
import { ApiError, jsonBody, notFound } from '../http.ts'
import { LIMITS, countAttempt } from '../rate-limit.ts'

const connectionBody = z.object({
  provider: z.enum(['anthropic', 'openai']),
  /** Only for `openai`. */
  baseUrl: z.string().max(500).optional(),
  model: z.string().trim().min(1).max(200),
  /** Left out: the one that is stored. Null: none. It goes into a header, so nothing but plain characters. */
  apiKey: z.string().trim().regex(/^[\x21-\x7e]{1,1000}$/, 'That does not look like a key.').nullish(),
  allowPrivateNetwork: z.boolean().default(false),
})
const settingsBody = z
  .object({ allowPrivateCode: z.boolean(), dailyLimit: z.number().int().min(0).max(10_000) })
  .partial()
  .refine((changes) => Object.values(changes).some((value) => value !== undefined), 'Nothing to change.')

async function settingsOf({ workspace, isAdmin }: Auth) {
  const connection = await connectionOf(workspace.id)
  return {
    /** Whose settings these are, so that a page never shows one workspace's as another's. */
    workspaceId: workspace.id,
    /** Without an encryption key nothing can be connected. */
    canConnect: integrationsEnabled(),
    /** Whether this person may have it reach a server on a private network. */
    mayAllowPrivateNetwork: isAdmin,
    usedToday: await usedToday(db, workspace.id),
    // Named one by one, so that the key is never sent back.
    connection: connection && {
      provider: connection.provider,
      baseUrl: connection.provider === 'openai' ? connection.baseUrl : null,
      model: connection.model,
      hasKey: connection.secrets !== null,
      allowPrivateNetwork: connection.allowPrivateNetwork,
      allowPrivateCode: connection.allowPrivateCode,
      dailyLimit: connection.dailyLimit,
    },
  }
}

const isSameServer = (before: AiConnection, provider: string, baseUrl: string) =>
  before.provider === provider && new URL(before.baseUrl).origin === new URL(baseUrl).origin

/** Mounted at `/ai`. */
export const aiRoutes = new Hono<AppEnv>()
  .use(async (c, next) => {
    requireSession(c.var.auth)
    await next()
  })
  .use(requireShownViewer)
  .use(requireOwner)

  .get('/settings', async (c) => c.json(await settingsOf(c.var.auth)))

  /** Connects a model, or changes the one there is. It is tried out first. */
  .put('/connection', jsonBody(connectionBody), async (c) => {
    requireKey()
    const { workspace, isAdmin } = c.var.auth
    const { provider, model, apiKey: given, ...input } = c.req.valid('json')
    const baseUrl = provider === 'anthropic' ? anthropic.baseUrl : readBaseUrl(input.baseUrl ?? '')
    if (!baseUrl) throw new ApiError(400, 'invalid_request', 'baseUrl: Enter a full address, such as https://api.openai.com/v1.')
    const before = await connectionOf(workspace.id)
    const isSame = before !== null && isSameServer(before, provider, baseUrl)
    const allowPrivateNetwork = provider === 'openai' && input.allowPrivateNetwork
    // An owner who does not run the installation could otherwise look around in its network.
    if (allowPrivateNetwork && !isAdmin && !(isSame && before.allowPrivateNetwork)) {
      throw new ApiError(403, 'forbidden', 'Only an administrator of this installation can allow a private network address.')
    }
    // A stored key only ever goes to the server it was entered for.
    if (given === undefined && before?.secrets && !isSame) throw new ApiError(400, 'key_needed', 'Enter the key for the new provider or address.')
    if (provider === 'anthropic' && !given && !(given === undefined && before?.secrets)) throw new ApiError(400, 'key_needed', 'Enter an API key.')
    countAttempt(c, LIMITS.connectAiPerUser, c.var.auth.user.id)
    try {
      const apiKey = given === undefined ? before && openAiKey(before) : given
      await tryModel({ provider, baseUrl, model, apiKey, allowPrivateNetwork })
    } catch (error) {
      if (error instanceof ModelError || error instanceof ProviderError) throw new ApiError(400, 'provider_failed', error.message)
      throw error
    }

    await db.transaction(async (tx) => {
      const [now] = await tx.select().from(aiConnections).where(eq(aiConnections.workspaceId, workspace.id)).for('update')
      const isUnchanged = now?.id === before?.id && now?.secrets === before?.secrets && now?.baseUrl === before?.baseUrl
      const id = now?.id ?? randomUUID()
      const values = {
        ...{ provider, baseUrl, model, allowPrivateNetwork },
        ...(given === undefined ? {} : { secrets: given === null ? null : sealAiKey(id, given) }),
        // Allowed for the provider it was, and not for whoever comes after it.
        ...(isSame ? {} : { allowPrivateCode: false }),
      }
      const saved = !isUnchanged
        ? []
        : now
          ? await tx.update(aiConnections).set(values).where(eq(aiConnections.id, id)).returning({ id: aiConnections.id })
          : await tx.insert(aiConnections).values({ id, workspaceId: workspace.id, ...values }).onConflictDoNothing().returning({ id: aiConnections.id })
      if (saved.length === 0) throw new ApiError(409, 'connection_changed', 'Another owner changed this in the meantime. Try again.')
    })
    return c.json(await settingsOf(c.var.auth))
  })

  .patch('/settings', jsonBody(settingsBody), async (c) => {
    const changed = await db
      .update(aiConnections)
      .set(c.req.valid('json'))
      .where(eq(aiConnections.workspaceId, c.var.auth.workspace.id))
      .returning({ id: aiConnections.id })
    if (changed.length === 0) throw notFound('Connection')
    return c.json(await settingsOf(c.var.auth))
  })

  /** Deletes the key and every guide. One that is being written has nowhere to be saved after that. */
  .delete('/connection', async (c) => {
    const { workspace } = c.var.auth
    await db.transaction(async (tx) => {
      const removed = await tx.delete(aiConnections).where(eq(aiConnections.workspaceId, workspace.id)).returning({ id: aiConnections.id })
      if (removed.length === 0) throw notFound('Connection')
      await tx.delete(pullRequestGuides).where(eq(pullRequestGuides.workspaceId, workspace.id))
    })
    return c.body(null, 204)
  })
