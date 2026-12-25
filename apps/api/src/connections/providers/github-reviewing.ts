/**
 * What GitHub is asked when an agent's review is posted. See docs/agents-reviews.md. Approving and asking for
 * changes, which can block a merge, are missing on purpose, and have to stay so.
 */
import { z } from 'zod'
import type { ActorClient } from '../actor.ts'
import type { ProviderClient, RequestOptions } from '../client.ts'
import type { RepoRef, Side } from '../code-host.ts'
import { parsed, repoPath } from './github-pulls.ts'

export interface ReviewComment {
  path: string
  side: Side
  line: number
  /** Set when it is about several lines. */
  startLine: number | null
  body: string
}

export interface ReviewingHost {
  /** Posts a review that only comments, about exactly this commit. Returns its id. */
  post(actor: ActorClient, repo: RepoRef, number: number, review: { commit: string; body: string; comments: ReviewComment[] }): Promise<string>
  /**
   * Which of the two requests that a review needs this is: looking at the pull request, or posting the review. Null
   * for any other, which `actForReview` does not send. Decided from what would be sent, never from `isRead`.
   */
  kindOf(client: ProviderClient, repo: RepoRef, number: number, address: string, options: RequestOptions): 'read' | 'write' | null
}

const sideOf = (side: Side) => (side === 'old' ? 'LEFT' : 'RIGHT')

const sent = z.strictObject({
  commit_id: z.string(),
  body: z.string(),
  event: z.literal('COMMENT'),
  comments: z.array(
    z.strictObject({ path: z.string(), body: z.string(), line: z.number(), side: z.string(), start_line: z.number().optional(), start_side: z.string().optional() }),
  ),
})

export const githubReviewing: ReviewingHost = {
  async post(actor, repo, number, { commit, body, comments }) {
    const review: z.infer<typeof sent> = {
      commit_id: commit,
      body,
      event: 'COMMENT',
      comments: comments.map(({ path, side, line, startLine, body: text }) => ({
        ...{ path, body: text, line, side: sideOf(side) },
        ...(startLine === null ? {} : { start_line: startLine, start_side: sideOf(side) }),
      })),
    }
    const { data } = await actor.api(`${repoPath(repo)}/pulls/${number}/reviews`, { method: 'POST', json: review })
    return String(parsed(actor, z.object({ id: z.number() }), data).id)
  },

  kindOf(client, repo, number, address, { method = 'GET', json, form, query, authorization, headers }) {
    const pull = `${client.apiUrl}${repoPath(repo)}/pulls/${number}`
    // A header can turn a request into another one, as `X-HTTP-Method-Override` does.
    if (form || query || headers || authorization !== undefined) return null
    if (method === 'GET') return address === pull && json === undefined ? 'read' : null
    return method === 'POST' && address === `${pull}/reviews` && sent.safeParse(json).success ? 'write' : null
  },
}
