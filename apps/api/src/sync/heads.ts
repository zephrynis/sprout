import { asc, eq, inArray } from 'drizzle-orm'
import type { MiddlewareHandler } from 'hono'
import type { AppEnv } from '../auth.ts'
import type { Transaction } from '../connections/lock.ts'
import { db } from '../db/client.ts'
import { syncHeads } from '../db/schema.ts'

/**
 * For a transaction that changes several workspaces: takes their versions in the order that everyone does. The
 * triggers would take them in the order of the changes, and two such transactions could wait for each other. Call
 * it last, because every other transaction has all its other locks by the time it takes this one.
 */
export async function lockHeads(tx: Transaction, workspaceIds: string[]) {
  if (workspaceIds.length < 2) return
  await tx.select({ id: syncHeads.workspaceId }).from(syncHeads).where(inArray(syncHeads.workspaceId, workspaceIds)).orderBy(asc(syncHeads.workspaceId)).for('update')
}

/** Tells a browser which version includes what it has just changed. */
export const tellVersion: MiddlewareHandler<AppEnv> = async (c, next) => {
  await next()
  if (c.req.method === 'GET' || !c.res.ok || c.var.auth?.sessionId == null) return
  const [head] = await db.select({ version: syncHeads.version }).from(syncHeads).where(eq(syncHeads.workspaceId, c.var.auth.workspace.id))
  if (head) c.header('X-Sync-Version', String(head.version))
}
