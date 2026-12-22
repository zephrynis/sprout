/**
 * Sign-ins and setups that leave Sprout and come back. Each is stored under a hash of the
 * `state` the provider returns, works once, and only for the person who started it.
 */
import { randomBytes, randomUUID } from 'node:crypto'
import { and, eq, gt, lt } from 'drizzle-orm'
import { hashToken } from '../auth.ts'
import { db } from '../db/client.ts'
import { connectionAttempts } from '../db/schema.ts'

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

type NewAttempt = Omit<typeof connectionAttempts.$inferInsert, 'stateHash' | 'expiresAt' | 'purpose'> & { purpose: Purpose }

/** Records an attempt. Returns its id and the `state` to send, which is stored only as a hash. */
export async function startAttempt(attempt: NewAttempt) {
  const state = randomBytes(32).toString('base64url')
  const id = attempt.id ?? randomUUID()
  await db.delete(connectionAttempts).where(lt(connectionAttempts.expiresAt, new Date()))
  await db.insert(connectionAttempts).values({
    ...attempt,
    id,
    stateHash: hashToken(state),
    expiresAt: new Date(Date.now() + LIFETIME[attempt.purpose]),
  })
  return { id, state }
}

/** Uses up the attempt a `state` belongs to. Null if it is unknown, used, expired, or not this person's. */
export async function takeAttempt(state: string, integrationId: string, userId: string): Promise<Attempt | null> {
  if (!state) return null
  // Deleting as we look it up makes each attempt single-use.
  const [attempt] = await db.delete(connectionAttempts).where(eq(connectionAttempts.stateHash, hashToken(state))).returning()
  if (!attempt || attempt.expiresAt < new Date()) return null
  return attempt.integrationId === integrationId && attempt.userId === userId ? attempt : null
}

/** An attempt waiting for its owner to choose repositories. */
export async function findChoice(id: string, userId: string, workspaceId: string): Promise<Attempt | null> {
  const [attempt] = await db
    .select()
    .from(connectionAttempts)
    .where(
      and(
        eq(connectionAttempts.id, id),
        eq(connectionAttempts.purpose, 'choose'),
        eq(connectionAttempts.userId, userId),
        eq(connectionAttempts.workspaceId, workspaceId),
        gt(connectionAttempts.expiresAt, new Date()),
      ),
    )
  return attempt ?? null
}
