/** Run after restoring a backup, so that every browser reads its copy anew. See docs/sync.md. */
import { sql } from 'drizzle-orm'
import { db, pool } from './client.ts'
import { syncHeads } from './schema.ts'

const { rowCount } = await db.update(syncHeads).set({ epoch: sql`gen_random_uuid()` })
console.log(`Open web apps will read their copy of ${rowCount} workspace(s) anew.`)
await pool.end()
