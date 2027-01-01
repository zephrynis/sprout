/**
 * What the worker does differently for a run that reviews: it begins with the changes as they are then, and ends
 * with posting what the agent found. Both happen under the worker's claim, and either can be cut off at any moment.
 */
import { and, asc, eq } from 'drizzle-orm'
import { actForReview } from '../connections/actor.ts'
import { ProviderError } from '../connections/client.ts'
import { db } from '../db/client.ts'
import { agentReviews, agentRunEvents, agentRunRepositories, agentRuns, connections, integrations, pullRequestActions, pullRequests, repositories } from '../db/schema.ts'
import { ApiError } from '../http.ts'
import { actionsEnabled } from '../pulls/acting.ts'
import { forgetPages } from '../pulls/pages-cache.ts'
import { enqueue } from '../pulls/queue.ts'
import { readConversation, readFiles } from '../pulls/reading.ts'
import type { RepositoryRow } from '../pulls/repositories.ts'
import { readThrough, syncPullRequest } from '../pulls/sync.ts'
import { type Claimed, type Run, whileMine } from './claim.ts'
import { RunProblem, ask } from './problem.ts'
import { titleOf } from './programs.ts'
import { composeReview, markOf, placesOf, promptForReview, readAnswer } from './review-text.ts'

type Review = typeof agentReviews.$inferSelect

async function reviewOf(run: Run): Promise<Review> {
  const [review] = await db.select().from(agentReviews).where(eq(agentReviews.runId, run.id))
  if (!review) throw new Error('This run is no review.')
  return review
}

/** The review was about to be sent to the host, and nobody has found out yet whether it arrived. */
export const isPosting = async (run: Run) => (await reviewOf(run)).posting === 'started'

/**
 * Fixes what is reviewed: one commit, and exactly the changes it brings. Returns the commit. A later look, or
 * another instance, goes on with what was fixed first.
 */
export async function beginReview(run: Claimed, repository: RepositoryRow, name: string): Promise<string> {
  const { number } = await reviewOf(run)
  const [integration] = await db.select().from(integrations).where(eq(integrations.id, repository.integrationId))
  // Before the agent works for nothing.
  if (integration && !actionsEnabled(integration)) throw actionsOff(integration.name)
  const pull = await ask(syncPullRequest(repository, number))
  if (!pull || !integration) throw new RunProblem('This workspace no longer shows the repository.')
  if (pull.state !== 'open' && pull.state !== 'draft') throw new RunProblem('The pull request is no longer open.')
  const found = { pull, repository, integration }
  const [{ files, truncated, headSha }, { description }] = await Promise.all([ask(readFiles(found)), ask(readConversation(found))])
  // Tried again in a moment.
  if (headSha !== pull.headSha) throw new ProviderError('unavailable', 'The pull request is changing at the moment.')
  if (files.length === 0) throw new RunProblem('The pull request changes no files.')
  const input = promptForReview({
    ...{ repository: name, number, title: pull.title, description, sourceBranch: pull.sourceBranch, targetBranch: pull.targetBranch },
    ...{ commit: headSha, files, truncated },
  })
  const fixed = await whileMine(run, async (tx, now) => {
    const [opened] = await tx
      .select({ id: agentRunRepositories.id, baseSha: agentRunRepositories.baseSha })
      .from(agentRunRepositories)
      .where(eq(agentRunRepositories.runId, run.id))
    if (opened.baseSha) return { input: now.input, commit: opened.baseSha }
    await tx.update(agentRunRepositories).set({ baseSha: headSha }).where(eq(agentRunRepositories.id, opened.id))
    await tx.update(agentReviews).set({ headSha, places: placesOf(files) }).where(eq(agentReviews.runId, run.id))
    await tx.update(agentRuns).set({ input }).where(eq(agentRuns.id, run.id))
    return { input, commit: headSha }
  })
  run.input = fixed.input
  return fixed.commit
}

const actionsOff = (host: string) => new RunProblem(`An administrator has turned off changing pull requests at ${host} from Sprout, and a review is posted there.`)

/** All that the agent said, in one piece. The runner cuts long messages into several. */
async function saidBy(run: Run) {
  const rows = await db
    .select({ text: agentRunEvents.text })
    .from(agentRunEvents)
    .where(and(eq(agentRunEvents.runId, run.id), eq(agentRunEvents.kind, 'message')))
    .orderBy(asc(agentRunEvents.sequence))
  return rows.map(({ text }) => text).join('')
}

/**
 * Posts what the agent found, once. False if the run was stopped before anything was sent. For one that was stopped
 * after that, this only finds out whether it arrived.
 */
export async function postReview(run: Claimed): Promise<boolean> {
  const review = await reviewOf(run)
  if (review.posting === 'done') return true
  if (run.stopRequestedAt && review.posting !== 'started') return false
  const [found] = await db
    .select({ repository: repositories, integration: integrations })
    .from(agentRunRepositories)
    .innerJoin(repositories, eq(repositories.id, agentRunRepositories.repositoryId))
    .innerJoin(integrations, eq(integrations.id, repositories.integrationId))
    .where(eq(agentRunRepositories.runId, run.id))
  if (!found || !review.headSha) throw new RunProblem('This workspace no longer shows the repository.')
  const { repository, integration } = found
  const { headSha: commit, number } = review
  const [account] = run.connectionId ? await db.select({ id: connections.accountId, name: connections.accountName }).from(connections).where(eq(connections.id, run.connectionId)) : []
  const [pull] = await db.select({ id: pullRequests.id }).from(pullRequests).where(and(eq(pullRequests.repositoryId, repository.id), eq(pullRequests.number, number)))

  const saveEnd = async (changes: Partial<Review>, result: 'done' | 'refused' | 'failed' | 'unknown') => {
    await whileMine(run, async (tx) => {
      await tx.update(agentReviews).set(changes).where(eq(agentReviews.runId, run.id))
      await tx.update(pullRequestActions).set({ result }).where(and(eq(pullRequestActions.requestId, run.id), eq(pullRequestActions.action, 'agent_review')))
    })
  }
  const posted = async (hostReviewId: string) => {
    await saveEnd({ posting: 'done', hostReviewId }, 'done')
    // The page of the pull request then shows it, and does not take its account for a reviewer.
    if (pull) forgetPages(pull.id)
    await enqueue(db, repository.id, [number])
    return true
  }

  if (review.posting === 'started') {
    // Whoever sent it is gone, or got no answer. It is never sent twice, so it is there or nobody knows.
    const { reviews } = await readThrough(repository, (client, code) => code.pullRequest(client, repository, number))
    const ours = reviews.find(({ author, body }) => account && author?.id === account.id && body.includes(markOf(run.id)))
    if (ours) return posted(ours.id)
    await saveEnd({ verdict: null, findings: null }, 'unknown')
    throw new RunProblem(`${integration.name} did not answer in time, and the review is not there. It may still arrive, so look at the pull request before you ask again.`)
  }

  if (!actionsEnabled(integration)) throw actionsOff(integration.name)
  const answer = readAnswer(await saidBy(run))
  if (!answer) throw new RunProblem('The agent did not give its review in the form that Sprout asked for, so nothing was posted. Its log has what it said.')
  const composed = composeReview({ runId: run.id, commit, places: review.places ?? [], program: titleOf(run.agent) }, answer)
  const mayPost = await whileMine(run, async (tx, now) => {
    // Locked, so a stop comes either before this and is seen, or after it. Then `actForReview` looks once more.
    if (now.stopRequestedAt) return false
    await tx.update(agentReviews).set({ posting: 'started', verdict: composed.verdict, findings: composed.findings }).where(eq(agentReviews.runId, run.id))
    // Like everything else that is done with someone's account.
    await tx
      .insert(pullRequestActions)
      .values({
        ...{ workspaceId: run.workspaceId, userId: run.starterId, requestId: run.id, action: 'agent_review', result: 'started' },
        ...{ repositoryName: repository.name, pullRequestId: pull?.id ?? null, number, headSha: commit, accountName: account?.name ?? '' },
      })
      .onConflictDoUpdate({ target: [pullRequestActions.userId, pullRequestActions.requestId], set: { result: 'started' } })
    return true
  })
  if (!mayPost) return false

  let hasWritten = false
  try {
    const id = await actForReview(run.id, async (actor, { provider }, repo) => {
      const post = (withAll: boolean) => {
        const comments = withAll ? [] : composed.comments
        return provider.code!.reviewing!.post(actor, repo, number, { commit, body: composed.body(withAll), comments })
      }
      try {
        // Also makes sure that this is still the same repository.
        await provider.code!.version(actor, repo, number)
        return await post(false)
      } catch (error) {
        // It takes all or nothing, and may see the lines differently, such as after a push that rewrote the branch.
        const isAboutLines = error instanceof ProviderError && error.status === 422 && composed.comments.length > 0
        if (!isAboutLines) throw error
        return await post(true)
      } finally {
        hasWritten = actor.hasWritten
      }
    })
    return await posted(id)
  } catch (error) {
    const isRefused = error instanceof ApiError
    if (!isRefused && !(error instanceof ProviderError)) throw error
    const mayHaveArrived = !isRefused && hasWritten && error.kind === 'unavailable' && error.retryAt === null && (error.status === null || error.status >= 500)
    // The next look finds out.
    if (mayHaveArrived) throw error
    await saveEnd({ posting: null, verdict: null, findings: null }, isRefused || error.isAnswer ? 'refused' : 'failed')
    if (isRefused && error.code === 'run_ended') return false
    if (isRefused || error.kind === 'rejected') throw new RunProblem(`The review could not be posted. ${error.message}`)
    if (error.isAnswer) throw new RunProblem(`${integration.name} did not accept the review. The account it was asked for with may not be allowed to comment there, or the commit it is about is gone.`)
    throw error
  }
}
