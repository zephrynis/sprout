/** The list of what to read next. Events and polls add to it; `worker.ts` works through it. */
import { and, eq, inArray, sql } from 'drizzle-orm'
import type { Database } from '../db/client.ts'
import { syncJobs } from '../db/schema.ts'

/** The whole list of a repository, as opposed to one pull request. */
export const WHOLE = 0

/**
 * Asks for pull requests to be read soon. Asking again before it has happened changes nothing, so
 * thirty events about one push are read once. Asking while one is being read makes it happen again.
 */
export async function enqueue(database: Pick<Database, 'insert'>, repositoryId: string, numbers: number[], delayMs = 0) {
  if (numbers.length === 0) return
  const runAt = new Date(Date.now() + delayMs)
  await database
    .insert(syncJobs)
    .values([...new Set(numbers)].sort((a, b) => a - b).map((number) => ({ repositoryId, number, runAt })))
    .onConflictDoUpdate({
      target: [syncJobs.repositoryId, syncJobs.number],
      // A job being worked on has a time in the future, so this always changes that.
      set: { runAt: sql`least(${syncJobs.runAt}, excluded.run_at)`, attempts: 0 },
    })
}

/** Drops jobs for pull requests that have just been read for another reason. */
export const dequeue = (database: Pick<Database, 'delete'>, repositoryId: string, numbers: number[]) =>
  database.delete(syncJobs).where(and(eq(syncJobs.repositoryId, repositoryId), inArray(syncJobs.number, numbers)))
