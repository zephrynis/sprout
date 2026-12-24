/**
 * Whoever looks at a run claims it for a moment, and saves things about it only while that holds. See
 * `worker.ts`. This is also what makes a run do one thing at a time: opening its repository, publishing
 * and ending all happen under the claim.
 */
import { and, eq } from 'drizzle-orm'
import { db } from '../db/client.ts'
import { agentRuns } from '../db/schema.ts'
import type { Transaction } from '../connections/lock.ts'

export type Run = typeof agentRuns.$inferSelect
export type Claimed = Run & { claimId: string }

/** Another instance has taken over. */
export class ClaimLost extends Error {}

export const mine = (run: Claimed) => and(eq(agentRuns.id, run.id), eq(agentRuns.claimId, run.claimId))

/** Saves something about the run, unless another instance has taken over by now. */
export async function save(run: Claimed, changes: Partial<Run>, database: Pick<Transaction, 'update'> = db) {
  const [saved] = await database.update(agentRuns).set(changes).where(mine(run)).returning({ id: agentRuns.id })
  if (!saved) throw new ClaimLost()
  Object.assign(run, changes)
}

/** For right before something that cannot be taken back. The runner itself refuses what still comes too late. */
export async function mustHoldClaim(run: Claimed) {
  const [held] = await db.select({ id: agentRuns.id }).from(agentRuns).where(mine(run))
  if (!held) throw new ClaimLost()
}

/**
 * Saves things that belong to the run in other tables. The run stays locked meanwhile, so nobody can
 * take it over, stop it or settle a push between the check of the claim and the change.
 */
export function whileMine<T>(run: Claimed, change: (tx: Transaction, now: Run) => Promise<T>): Promise<T> {
  return db.transaction(async (tx) => {
    const [now] = await tx.select().from(agentRuns).where(mine(run)).for('update')
    if (!now) throw new ClaimLost()
    return change(tx, now)
  })
}
