import { migrate } from 'drizzle-orm/node-postgres/migrator'
import { db, pool } from './client.ts'

const migrationsFolder = (await import('node:url')).fileURLToPath(new URL('../../drizzle', import.meta.url))

/** Any fixed number: every Sprout instance asks Postgres for the same lock by using it. */
const MIGRATION_LOCK = 7_776_877

/**
 * Applies the migrations that have not run yet. Safe to call from several API instances
 * starting together: a database-wide lock makes them take turns, and all but the first
 * find nothing left to do.
 */
export async function runMigrations() {
  // The lock belongs to this one connection, so hold on to it until the work is done.
  const client = await pool.connect()
  try {
    await client.query('select pg_advisory_lock($1)', [MIGRATION_LOCK])
    try {
      await migrate(db, { migrationsFolder })
    } finally {
      await client.query('select pg_advisory_unlock($1)', [MIGRATION_LOCK])
    }
  } finally {
    client.release()
  }
}

// `pnpm db:migrate`: apply migrations and exit, for running them as their own deploy step.
if (import.meta.main) {
  await runMigrations()
  console.log('Migrations are up to date.')
  await pool.end()
}
