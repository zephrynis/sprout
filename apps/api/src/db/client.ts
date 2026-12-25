import { drizzle } from 'drizzle-orm/node-postgres'
import pg from 'pg'
import * as schema from './schema.ts'

const connectionString = process.env.DATABASE_URL
if (!connectionString) {
  throw new Error('DATABASE_URL is not set. See apps/api/.env.example.')
}

export const pool = new pg.Pool({ connectionString })

// `casing` maps camelCase fields in the schema to snake_case columns in Postgres.
export const db = drizzle(pool, { schema, casing: 'snake_case' })

// A follow-up reserves its branches in a transaction while the draft action uses the normal pool.
// Even starts waiting on the same prefix must leave connections available for that action.
export const followUpDb = drizzle(new pg.Pool({ connectionString, max: 2, allowExitOnIdle: true }), { schema, casing: 'snake_case' })

/** The database, or a transaction on it; lets helpers run inside either. */
export type Database = Pick<typeof db, 'select' | 'selectDistinct' | 'insert' | 'update' | 'delete'>
