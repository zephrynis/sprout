/**
 * Keeps credentials with the server they were tried on.
 *
 * Trying credentials takes a request to the provider, during which an administrator may change
 * the integration. Everything that stores credentials, or uses up or starts an attempt, therefore
 * locks the integration's row and compares it with what was used. Changes to an integration take
 * the same lock.
 *
 * Always lock the integration before touching connections or attempts, so nothing can deadlock.
 */
import { eq } from 'drizzle-orm'
import { db } from '../db/client.ts'
import { integrations } from '../db/schema.ts'
import { ApiError, notFound } from '../http.ts'
import type { Method } from './registry.ts'

type Integration = typeof integrations.$inferSelect
export type Transaction = Parameters<Parameters<typeof db.transaction>[0]>[0]

/** The integration is no longer the one that was used, so the result must not be saved. */
export class IntegrationChangedError extends ApiError {
  constructor() {
    super(409, 'integration_changed', 'An administrator changed this service in the meantime. Try again.')
  }
}

/** Locks an integration until the transaction ends, and returns it as it is now. */
export async function lockIntegration(tx: Transaction, id: string): Promise<Integration | null> {
  const [integration] = await tx.select().from(integrations).where(eq(integrations.id, id)).for('update')
  return integration ?? null
}

/**
 * Saves something that is only right for the integration as it was `used`. With a sign-in method
 * the integration must also still be turned on, and sign in through the same app; without one,
 * only the server has to be the same.
 */
export function savingFor<T>(used: Integration, method: Method | null, save: (tx: Transaction) => Promise<T>): Promise<T> {
  return db.transaction(async (tx) => {
    const now = await lockIntegration(tx, used.id)
    if (!now) throw notFound('Integration')
    const sameServer = now.baseUrl === used.baseUrl && now.allowPrivateNetwork === used.allowPrivateNetwork
    const sameApp = now.config.clientId === used.config.clientId && now.config.appId === used.config.appId
    if (!sameServer || (method !== null && !now.enabled) || (method !== null && method !== 'token' && !sameApp)) {
      throw new IntegrationChangedError()
    }
    return save(tx)
  })
}
