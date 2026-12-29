/** Forgets deleted items after a while. Copies that are older than that are read anew. */
import { and, eq, inArray, lt, max, notExists, sql } from 'drizzle-orm'
import { db } from '../db/client.ts'
import { pullRequests, syncChanges, syncHeads } from '../db/schema.ts'

const HOUR = 60 * 60_000
const KEEP = 30 * 24 * HOUR

export async function prune(before = new Date(Date.now() - KEEP)) {
  const isOld = and(eq(syncChanges.deleted, true), lt(syncChanges.changedAt, before))
  const due = await db.selectDistinct({ workspaceId: syncChanges.workspaceId }).from(syncChanges).where(isOld)
  for (const { workspaceId } of due) {
    await db.transaction(async (tx) => {
      // First, so that nothing is written about what is being removed.
      await tx.select({ id: syncHeads.workspaceId }).from(syncHeads).where(eq(syncHeads.workspaceId, workspaceId)).for('update')
      const mine = and(eq(syncChanges.workspaceId, workspaceId), isOld)
      const [{ version }] = await tx.select({ version: max(syncChanges.version) }).from(syncChanges).where(mine)
      if (version === null) return
      await tx.delete(syncChanges).where(mine)
      await tx.update(syncHeads).set({ prunedTo: sql`greatest(${syncHeads.prunedTo}, ${version})` }).where(eq(syncHeads.workspaceId, workspaceId))
    })
  }
  // Pull requests go with their repository, without being marked as deleted.
  const orphans = db
    .select({ workspaceId: syncChanges.workspaceId, id: syncChanges.entityId })
    .from(syncChanges)
    .where(and(eq(syncChanges.entity, 'pull'), eq(syncChanges.deleted, false), notExists(db.select({ one: sql`1` }).from(pullRequests).where(eq(pullRequests.id, syncChanges.entityId)))))
  const ids = (await orphans).map(({ id }) => id)
  if (ids.length > 0) await db.delete(syncChanges).where(and(eq(syncChanges.entity, 'pull'), inArray(syncChanges.entityId, ids)))
}

export function startPruning() {
  const run = () => void prune().catch((error: unknown) => console.error('Forgetting deleted items failed:', error))
  run()
  setInterval(run, 6 * HOUR).unref()
}
