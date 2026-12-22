/**
 * Tests every connection about once a day. That finds tokens that were revoked, and keeps idle
 * sign-ins alive: a Forgejo refresh token, for one, ends after about 30 days without use.
 */
import { and, eq, isNull, lt, ne, or } from 'drizzle-orm'
import { db, pool } from '../db/client.ts'
import { connectionAttempts, connections, integrations } from '../db/schema.ts'
import { checkConnection, integrationsEnabled } from './credentials.ts'

/** Any fixed number: every API instance asks Postgres for the same lock by using it. */
const CHECK_LOCK = 7_776_878
const DAY_MS = 24 * 60 * 60_000
/** How often to look for connections that are due. More often than daily, so a restart does not skip a day. */
const LOOK_EVERY_MS = 60 * 60_000

/** Checks the connections that are due. Returns how many, or null if another instance is doing it. */
export async function checkDueConnections(): Promise<number | null> {
  await db.delete(connectionAttempts).where(lt(connectionAttempts.expiresAt, new Date()))
  if (!integrationsEnabled()) return 0
  // The lock belongs to this one connection, so hold on to it until the work is done.
  const client = await pool.connect()
  try {
    const { rows } = await client.query('select pg_try_advisory_lock($1) as locked', [CHECK_LOCK])
    if (!rows[0].locked) return null
    try {
      const due = await db
        .select({ id: connections.id })
        .from(connections)
        .innerJoin(integrations, eq(integrations.id, connections.integrationId))
        .where(
          and(
            eq(integrations.enabled, true),
            // Credentials that were refused stay refused until someone reconnects.
            ne(connections.status, 'expired'),
            or(isNull(connections.lastCheckedAt), lt(connections.lastCheckedAt, new Date(Date.now() - DAY_MS))),
          ),
        )
      for (const { id } of due) await checkConnection(id)
      return due.length
    } finally {
      await client.query('select pg_advisory_unlock($1)', [CHECK_LOCK])
    }
  } finally {
    client.release()
  }
}

export function startDailyChecks() {
  const run = () => {
    checkDueConnections().catch((error: unknown) => console.error('Checking connections failed:', error))
  }
  run()
  setInterval(run, LOOK_EVERY_MS).unref()
}
