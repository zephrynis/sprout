import { drizzle } from 'drizzle-orm/node-postgres'
import pg from 'pg'

const connectionString = process.env.DATABASE_URL
if (!connectionString) {
  throw new Error('DATABASE_URL is not set. See apps/api/.env.example.')
}

export const pool = new pg.Pool({ connectionString })

export const db = drizzle({ client: pool })

// A follow-up reserves its branches in a transaction while the draft action uses the normal pool.
// Even starts waiting on the same prefix must leave connections available for that action.
export const followUpDb = drizzle({ client: new pg.Pool({ connectionString, max: 2, allowExitOnIdle: true }) })

/** The database, or a transaction on it; lets helpers run inside either. */
export type Database = Pick<typeof db, 'select' | 'selectDistinct' | 'insert' | 'update' | 'delete'>
