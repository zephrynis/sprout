/**
 * `pnpm db:check`: confirms the database has every table and column this version of the
 * code expects, by reading from each table. Run after migrating a database that already
 * holds data, to catch a migration that left it out of step with the code.
 */
import { getTableName, is } from 'drizzle-orm'
import { PgTable } from 'drizzle-orm/pg-core'
import { db, pool } from './client.ts'
import * as schema from './schema.ts'

const tables = Object.values(schema).filter((value) => is(value, PgTable)) as PgTable[]
const problems: string[] = []

for (const table of tables) {
  try {
    // Selecting every column fails if any is missing or has been renamed.
    await db.select().from(table).limit(1)
  } catch (error) {
    const cause = error instanceof Error && error.cause instanceof Error ? error.cause.message : String(error)
    problems.push(`${getTableName(table)}: ${cause}`)
  }
}
await pool.end()

if (problems.length > 0) {
  console.error(`The database does not match the code:\n${problems.map((line) => `  ${line}`).join('\n')}`)
  process.exit(1)
}
console.log(`Database matches the code (${tables.length} tables).`)
