/** Which reviews at a host were written by agents here. Told by their ids: anyone can copy the text of one. */
import { and, eq, isNotNull } from 'drizzle-orm'
import type { Conversation } from '../connections/code-host.ts'
import { type Database, db } from '../db/client.ts'
import { agentReviews, agentRunRepositories } from '../db/schema.ts'

export async function agentReviewsOf(database: Pick<Database, 'select'>, repositoryId: string, number: number) {
  const rows = await database
    .select({ id: agentReviews.hostReviewId, runId: agentReviews.runId, verdict: agentReviews.verdict, commit: agentReviews.headSha })
    .from(agentReviews)
    .innerJoin(agentRunRepositories, eq(agentRunRepositories.runId, agentReviews.runId))
    .where(and(eq(agentRunRepositories.repositoryId, repositoryId), eq(agentReviews.number, number), isNotNull(agentReviews.hostReviewId)))
  return new Map(rows.map(({ id, ...review }) => [id!, review]))
}

/** Says of each review and comment whether an agent wrote it. A new object, because the host's answer is kept. */
export async function markAgentReviews(conversation: Conversation, repositoryId: string, number: number) {
  const byAgents = await agentReviewsOf(db, repositoryId, number)
  return {
    ...conversation,
    reviews: conversation.reviews.map((review) => ({ ...review, agent: byAgents.get(review.id) ?? null })),
    threads: conversation.threads.map((thread) => ({
      ...thread,
      comments: thread.comments.map(({ reviewId, ...comment }) => ({ ...comment, isByAgent: reviewId != null && byAgents.has(reviewId) })),
    })),
  }
}
