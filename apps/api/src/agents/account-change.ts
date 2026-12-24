/**
 * Before the sign-in of an account is replaced or removed: makes sure that no run can still start with
 * whatever takes its place. The runner only knows the volume, not whose sign-in is in it, and a start can
 * be held up between here and there for any time.
 */
import { and, eq, inArray, isNull, lte, or } from 'drizzle-orm'
import { db } from '../db/client.ts'
import { agentRuns, agentRunsAtRunner } from '../db/schema.ts'
import { RunnerRefusal, runner } from './runner.ts'

const REASON = 'The sign-in to Claude Code was being changed just as this run was about to use it.'

/** Whether the agent works or has worked. Then the runner starts it no second time, and itself protects the account meanwhile. */
const hasStarted = (id: string) =>
  runner.status(id).then(
    ({ work }) => work.state !== 'not_started',
    (error: unknown) => {
      if (error instanceof RunnerRefusal && error.code === 'not_found') return false
      throw error
    },
  )

/**
 * Only means something while the account is marked as busy, so that no other start can follow: see
 * `reserveAccount` in `worker.ts`. The runner never starts anything for a run that it was told to stop, also
 * if the start arrives later. Throws if it cannot be told, and then the account must not be changed.
 */
export async function stopPendingStarts(accountId: string) {
  const now = new Date()
  const runs = await db
    .select({ id: agentRunsAtRunner.runId, state: agentRuns.state })
    .from(agentRunsAtRunner)
    .leftJoin(agentRuns, eq(agentRuns.id, agentRunsAtRunner.runId))
    .where(
      or(
        // Deleted here, so it is not known any more whose account it was to use.
        isNull(agentRuns.id),
        and(
          eq(agentRuns.accountId, accountId),
          or(
            and(eq(agentRuns.state, 'preparing'), eq(agentRuns.stage, 'work')),
            // Has ended, but the runner has not confirmed yet that it knows.
            and(inArray(agentRuns.state, ['done', 'failed', 'stopped', 'timed_out']), or(eq(agentRuns.stopPending, true), lte(agentRuns.removeAt, now))),
          ),
        ),
      ),
    )
  for (const { id, state } of runs) {
    if (state === 'preparing') {
      if (await hasStarted(id)) continue
      // Saved first, as when a person stops it, so that the run says why.
      await db
        .update(agentRuns)
        .set({ stopRequestedAt: now, pushUntil: now, endReason: REASON })
        .where(and(eq(agentRuns.id, id), eq(agentRuns.state, 'preparing'), isNull(agentRuns.stopRequestedAt)))
    }
    await runner.stop(id)
  }
}
