/**
 * Sign-ins and setups that leave Sprout and come back. Each is stored under a hash of the
 * `state` the provider returns, works once, and only for the person who started it.
 */
import { randomBytes, randomUUID } from 'node:crypto'
import { and, eq, gt, inArray, lt, ne } from 'drizzle-orm'
import { z } from 'zod'
import { hashToken } from '../auth.ts'
import { db } from '../db/client.ts'
import { connectionAttempts, integrations } from '../db/schema.ts'
import type { Integration } from './credentials.ts'
import { type Transaction, lockIntegration, savingFor } from './lock.ts'

/**
 * - `connect`: someone is signing in to connect their own account.
 * - `install`: a workspace owner is signing in to show which app installations they can reach.
 * - `choose`: that owner is back, and choosing repositories.
 * - `create-app`: an administrator is creating a GitHub App.
 */
export type Purpose = 'connect' | 'install' | 'choose' | 'create-app'
export type Attempt = typeof connectionAttempts.$inferSelect

const MINUTE = 60_000
// GitHub allows an hour to finish creating an app.
const LIFETIME: Record<Purpose, number> = {
  connect: 10 * MINUTE,
  install: 10 * MINUTE,
  choose: 30 * MINUTE,
  'create-app': 60 * MINUTE,
}

const METHOD = { connect: 'oauth', install: 'app', choose: 'app', 'create-app': null } as const

type NewAttempt = Omit<typeof connectionAttempts.$inferInsert, 'stateHash' | 'expiresAt' | 'purpose' | 'integrationId'> & {
  purpose: Purpose
}

/**
 * Clears away attempts nobody finished in time, of every integration. It locks none of them, so it
 * must not wait for an attempt either: one that is in use is left for the next time.
 */
export async function deleteExpiredAttempts() {
  const expired = db
    .select({ id: connectionAttempts.id })
    .from(connectionAttempts)
    .where(lt(connectionAttempts.expiresAt, new Date()))
    .for('update', { skipLocked: true })
  await db.delete(connectionAttempts).where(inArray(connectionAttempts.id, expired))
}

/**
 * Records an attempt, unless the integration has changed since it was read. Returns its id and
 * the `state` to send, which is stored only as a hash.
 */
export async function startAttempt(integration: Integration, attempt: NewAttempt) {
  const state = randomBytes(32).toString('base64url')
  const id = attempt.id ?? randomUUID()
  await deleteExpiredAttempts()
  await savingFor(integration, METHOD[attempt.purpose], (tx) =>
    tx.insert(connectionAttempts).values({
      ...attempt,
      id,
      integrationId: integration.id,
      stateHash: hashToken(state),
      expiresAt: new Date(Date.now() + LIFETIME[attempt.purpose]),
    }),
  )
  return { id, state }
}

/** An attempt, with the integration as it was at that moment. */
export interface Taken {
  attempt: Attempt
  integration: Integration
}

/** Uses up the attempt a `state` belongs to. Null if it is unknown, used, expired, or not this person's. */
export async function takeAttempt(state: string, integrationId: string, userId: string): Promise<Taken | null> {
  if (!state) return null
  return db.transaction(async (tx) => {
    // Read together with the attempt: the code belongs to this server, and must not be sent to a later one.
    const integration = z.uuid().safeParse(integrationId).success ? await lockIntegration(tx, integrationId) : null
    // Deleting as we look it up makes each attempt single-use.
    const [attempt] = await tx.delete(connectionAttempts).where(eq(connectionAttempts.stateHash, hashToken(state))).returning()
    if (!attempt || !integration || attempt.expiresAt < new Date()) return null
    return attempt.integrationId === integrationId && attempt.userId === userId ? { attempt, integration } : null
  })
}

/** An attempt waiting for its owner to choose repositories. It stays until `claimChoice`. */
export async function findChoice(id: string, userId: string, workspaceId: string): Promise<Taken | null> {
  // One query, so the person's token cannot be paired with an address set after it was stored.
  const [found] = await db
    .select({ attempt: connectionAttempts, integration: integrations })
    .from(connectionAttempts)
    .innerJoin(integrations, eq(integrations.id, connectionAttempts.integrationId))
    .where(
      and(
        eq(connectionAttempts.id, id),
        eq(connectionAttempts.purpose, 'choose'),
        eq(connectionAttempts.userId, userId),
        eq(connectionAttempts.workspaceId, workspaceId),
        gt(connectionAttempts.expiresAt, new Date()),
      ),
    )
  return found ?? null
}

/** Uses up a choice as part of saving it. False if another request already has, or it has expired. */
export async function claimChoice(tx: Transaction, id: string): Promise<boolean> {
  const claimed = await tx
    .delete(connectionAttempts)
    .where(and(eq(connectionAttempts.id, id), eq(connectionAttempts.purpose, 'choose'), gt(connectionAttempts.expiresAt, new Date())))
    .returning({ id: connectionAttempts.id })
  return claimed.length === 1
}

/** Ends what people had started before the integration changed. Creating an app only depends on the address. */
export async function cancelAttempts(tx: Transaction, integrationId: string, { moved }: { moved: boolean }) {
  await tx
    .delete(connectionAttempts)
    .where(and(eq(connectionAttempts.integrationId, integrationId), moved ? undefined : ne(connectionAttempts.purpose, 'create-app')))
}
