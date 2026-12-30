/**
 * Repositories that an agent opens while it works. It is told which ones there are, and none is downloaded
 * before it asks. See docs/agents-design.md, section 6.
 *
 * The request is hostile: repository code can send it, too. What decides is what the starter saw when they
 * started the run, what holds in the workspace now, and what the code host lets the starter read now.
 *
 * Fetching takes longer than one look at a run, so each look takes the next step from what is saved:
 * `asked` before the runner hears of it, `fetching` once it has begun. If this ends in between, the same
 * commit is fetched once more, which changes nothing.
 */
import { and, eq } from 'drizzle-orm'
import { ProviderError } from '../connections/client.ts'
import { loadConnection, repositoryToken, useConnection } from '../connections/credentials.ts'
import type { Transaction } from '../connections/lock.ts'
import { db } from '../db/client.ts'
import { agentRunBranches, agentRunRepositories, agentRuns, agentSettings, repositories } from '../db/schema.ts'
import { ApiError } from '../http.ts'
import type { RepositoryRow } from '../pulls/repositories.ts'
import { type Claimed, type Run, mustHoldClaim, whileMine } from './claim.ts'
import { RunnerRefusal, type StageStatus, runner } from './runner.ts'
import { problemWith } from './runs.ts'

type Opened = typeof agentRunRepositories.$inferSelect

/** A repository that this run cannot fetch, for a reason that will not go away. The message is for people. */
export class CannotFetch extends Error {}

export async function openedAs(database: typeof db | Transaction, runId: string, name: string): Promise<Opened | null> {
  const [opened] = await database
    .select()
    .from(agentRunRepositories)
    .where(and(eq(agentRunRepositories.runId, runId), eq(agentRunRepositories.name, name)))
  return opened ?? null
}

/** The agent has its files. */
export const isThere = ({ opening, baseSha }: Opened) => opening === null && baseSha !== null

/** A clear no from the code host will not change by asking again. */
async function ask<T>(question: Promise<T>): Promise<T> {
  try {
    return await question
  } catch (error) {
    if (error instanceof ProviderError && (error.isAnswer || error.kind === 'rejected')) throw new CannotFetch(error.message)
    throw error
  }
}

/**
 * What there is to fetch, asked as the starter themselves, so that no agent reads what they cannot. This
 * client only reads. `from`: where to start, if that is fixed already. Otherwise it is the default branch.
 */
export function readToFetch(run: Run, repository: RepositoryRow, from: { branch: string; commit: string | null; follow?: string | null } | null) {
  if (!run.connectionId) throw new CannotFetch('The code host account it was started with has been disconnected.')
  return ask(
    useConnection(
      run.connectionId,
      async (client, { connection, provider }) => {
        if (connection.ownerType !== 'personal' || connection.userId !== run.starterId || connection.integrationId !== repository.integrationId) {
          throw new CannotFetch('The code host account it was started with is no longer theirs.')
        }
        const host = provider.code?.agents
        if (!host) throw new CannotFetch('Agents cannot work with this code host yet.')
        const { name, visibility, canWrite, defaultBranch } = await host.repository(client, repository)
        const branch = from?.branch ?? defaultBranch
        if (!branch) throw new CannotFetch(`${name} has no branch to start from.`)
        const tips = from?.follow ? new Map<string, string | null>() : null
        if (tips && from?.follow) {
          const taken = await db.select({ name: agentRunBranches.name }).from(agentRunBranches)
            .where(and(eq(agentRunBranches.runRepositoryId, from.follow), eq(agentRunBranches.takenOver, true)))
          // Exact names only: do not follow renames to another branch.
          for (const { name } of taken) tips.set(name, await provider.code!.publishing!.branchCommit(client, repository, name))
        }
        const commit = (tips ? null : from?.commit) ?? (await host.branchCommit(client, repository, branch))
        if (!commit) throw new CannotFetch(`${name} has no branch ${branch}.`)
        return { tips, name, visibility, canWrite, branch, commit, url: host.cloneUrl(client.baseUrl, name) }
      },
      { answers: true },
    ),
  )
}

/** Reads this repository alone. */
export async function tokenToFetch(repository: RepositoryRow) {
  const connection = await loadConnection(repository.connectionId)
  if (!connection) throw new CannotFetch('This workspace no longer shows the repository.')
  return ask(repositoryToken(connection, repository.hostId))
}

/** What the agent has to know about a repository that is there now. */
async function describe(run: Run, { name, baseBranch, access, visibility, canPublish }: Opened) {
  const [settings] = await db
    .select({ allowPrivateToPublic: agentSettings.allowPrivateToPublic })
    .from(agentSettings)
    .where(eq(agentSettings.workspaceId, run.workspaceId))
  return [
    `${name} is at /work/${name}, on the branch ${baseBranch}.`,
    ...(access === 'write' ? [] : ['It can only be read, so nothing can be published there.']),
    ...(visibility === 'public' && access === 'write' && !canPublish ? ['Nothing can be published there.'] : []),
    ...(visibility === 'public' ? [] : ['It is private.']),
    ...(visibility === 'public' || settings?.allowPrivateToPublic ? [] : ['From now on this run can publish nothing to public repositories.']),
  ].join(' ')
}

/** Everything the decision needs, or why the answer is no. */
async function decide(run: Run, offered: Run['offered'][number], opened: Opened | null) {
  const problem = await problemWith(db, { workspaceId: run.workspaceId, userId: run.starterId, issueKey: run.issueKey }, [offered.id])
  if (problem) return problem
  const [repository] = await db.select().from(repositories).where(eq(repositories.id, offered.id))
  if (!repository) return 'This workspace no longer shows the repository.'
  try {
    // An earlier look may have fixed the commit. If that was fetched, another one must not take its place.
    const seen = await readToFetch(run, repository, opened?.baseSha ? { branch: opened.baseBranch, commit: opened.baseSha } : null)
    return { repository, seen, token: await tokenToFetch(repository) }
  } catch (error) {
    // Also if the code host is away for now. The agent can go on without it, or try again.
    if (error instanceof CannotFetch || error instanceof ProviderError || error instanceof ApiError) return error.message
    throw error
  }
}

const finishOpening = (run: Claimed, id: string, changes: { baseSha?: null }) =>
  whileMine(run, (tx) => tx.update(agentRunRepositories).set({ opening: null, ...changes }).where(eq(agentRunRepositories.id, id)))

/**
 * Takes the next step for a request to open a repository, and answers once it is there or cannot be. The
 * worker calls this under its claim, like publishing, and with how the runner's latest fetch is going.
 */
export async function handleOpen(run: Claimed, request: { id: string; repository: string }, fetch: StageStatus) {
  const answer = (ok: boolean, message: string) => runner.answer(run.id, request.id, { ok, message })
  const wanted = request.repository.toLowerCase()
  const offered = run.offered.find(({ name }) => name.toLowerCase() === wanted)
  const opened = await openedAs(db, run.id, offered?.name ?? request.repository)
  if (opened && isThere(opened)) return answer(true, await describe(run, opened))
  // The same answer whether there is one that agents are kept out of, or none.
  if (!offered) return answer(false, `${request.repository} is not one of the repositories that this run can use.`)
  const no = (why: string) => answer(false, `${offered.name} could not be opened. ${why}`)

  if (opened?.opening === 'fetching') {
    if (fetch.state === 'running') return
    if (fetch.state === 'ended' && fetch.end.outcome === 'done') {
      await finishOpening(run, opened.id, {})
      return answer(true, await describe(run, opened))
    }
    // It starts anew if the agent asks again, from wherever the branch is then. The mark stays, and so does this
    // record, because a part of it may have arrived.
    await finishOpening(run, opened.id, { baseSha: null })
    return no(fetch.state === 'ended' && fetch.end.outcome === 'failed' ? fetch.end.message : 'It did not arrive.')
  }

  const decided = await decide(run, offered, opened)
  if (typeof decided === 'string') return no(decided)
  const { repository, seen, token } = decided
  // Before access is given. Neither the mark nor the record is ever taken back.
  const saved = await whileMine(run, async (tx, now) => {
    if (now.stopRequestedAt) return null
    if (seen.visibility !== 'public' && !now.openedPrivateAt) {
      await tx.update(agentRuns).set({ openedPrivateAt: new Date() }).where(eq(agentRuns.id, run.id))
    }
    const values = {
      ...{ repositoryId: repository.id, access: offered.canWrite && seen.canWrite ? 'write' : 'read', visibility: seen.visibility },
      canPublish: offered.canPublish === true && offered.canWrite && seen.canWrite && seen.visibility === 'public',
      ...{ baseBranch: seen.branch, baseSha: seen.commit, opening: 'asked' },
    }
    const [row] = await tx
      .insert(agentRunRepositories)
      // Under the name in the text that the starter saw, which says where the files are.
      .values({ runId: run.id, integrationId: repository.integrationId, hostId: repository.hostId, name: offered.name, ...values })
      .onConflictDoUpdate({ target: [agentRunRepositories.runId, agentRunRepositories.integrationId, agentRunRepositories.hostId], set: values })
      .returning()
    return row
  })
  if (!saved) return

  await mustHoldClaim(run)
  try {
    await runner.startFetch(run.id, { repository: offered.name, url: seen.url, branches: [{ name: seen.branch, commit: seen.commit }], token })
  } catch (error) {
    if (!(error instanceof RunnerRefusal)) throw error
    // The next look ends the run accordingly.
    if (error.code === 'stopped' || error.code === 'timed_out') return
    // On a conflict it had begun already and that answer was lost: nothing else is fetched meanwhile.
    if (error.code !== 'conflict') {
      await finishOpening(run, saved.id, { baseSha: null })
      return no('The runner cannot fetch it. Its address has to start with https://, and its branch needs an ordinary name.')
    }
  }
  await whileMine(run, (tx) => tx.update(agentRunRepositories).set({ opening: 'fetching' }).where(eq(agentRunRepositories.id, saved.id)))
}
