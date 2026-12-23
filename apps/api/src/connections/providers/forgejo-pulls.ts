/** Reading pull requests from Forgejo. */
import { z } from 'zod'
import { type ProviderClient, ProviderError } from '../client.ts'
import {
  type Check,
  type Comment,
  type HostUser,
  type PullSummary,
  type ReadingHost,
  type RepoRef,
  type Review,
  type Thread,
  checksStateOf,
  dateOrNull,
  reviewersOf,
  splitDiff,
} from '../code-host.ts'
import { readPages } from '../pages.ts'
import { parsed, repoPath, requireSame, webUrl } from './github-pulls.ts'

const user = z.object({ id: z.number(), login: z.string() }).nullish()
const branch = z.object({ ref: z.string(), sha: z.string(), repo_id: z.number() })
export const pullRow = z.object({
  number: z.number(),
  title: z.string(),
  body: z.string().nullish(),
  html_url: z.string(),
  state: z.string(),
  draft: z.boolean().nullish(),
  merged: z.boolean().nullish(),
  mergeable: z.boolean().nullish(),
  user,
  head: branch,
  base: branch,
  labels: z.array(z.object({ name: z.string() })).nullish(),
  created_at: z.string(),
  updated_at: z.string(),
  merged_at: z.string().nullish(),
  closed_at: z.string().nullish(),
  merged_by: user,
  additions: z.number().nullish(),
  deletions: z.number().nullish(),
  changed_files: z.number().nullish(),
  requested_reviewers: z.array(z.object({ id: z.number(), login: z.string() })).nullish(),
})
const review = z.object({
  id: z.number(),
  user,
  body: z.string().nullish(),
  state: z.string(),
  dismissed: z.boolean().nullish(),
  submitted_at: z.string(),
  comments_count: z.number().nullish(),
})
const comment = z.object({
  id: z.number(),
  user,
  body: z.string(),
  created_at: z.string(),
  updated_at: z.string(),
  html_url: z.string(),
})
const lineComment = comment.extend({
  path: z.string(),
  position: z.number().nullish(),
  original_position: z.number().nullish(),
  extra_lines_count: z.number().nullish(),
  resolver: user,
})

// An administrator can lower the page size, so a short page does not mean the last one.
const paging = { size: ['limit', 50] as [string, number], totalHeader: 'x-total-count' }

const toUser = (row: z.infer<typeof user>): HostUser | null => (row ? { id: String(row.id), name: row.login } : null)

function toSummary(client: ProviderClient, row: z.infer<typeof pullRow>): PullSummary {
  return {
    number: row.number,
    title: row.title,
    url: client.ownUrl(row.html_url),
    state: row.merged ? 'merged' : row.state !== 'open' ? 'closed' : row.draft ? 'draft' : 'open',
    author: toUser(row.user),
    sourceBranch: row.head.ref,
    targetBranch: row.base.ref,
    headSha: row.head.sha,
    labels: (row.labels ?? []).map(({ name }) => name),
    openedAt: new Date(row.created_at),
    updatedAt: new Date(row.updated_at),
    mergedAt: dateOrNull(row.merged_at),
    closedAt: dateOrNull(row.closed_at),
  }
}

const VERDICT: Record<string, Review['verdict']> = {
  APPROVED: 'approved',
  REQUEST_CHANGES: 'changes_requested',
  COMMENT: 'commented',
}

async function readReviews(client: ProviderClient, repo: RepoRef, number: number) {
  const { items, truncated } = await readPages(client, `${repoPath(repo)}/pulls/${number}/reviews`, { ...paging, page: z.array(review) })
  return {
    items,
    truncated,
    reviews: items.flatMap((row): Review[] =>
      VERDICT[row.state] && !row.dismissed
        ? [{ id: String(row.id), author: toUser(row.user), verdict: VERDICT[row.state], body: row.body ?? '', at: new Date(row.submitted_at) }]
        : [],
    ),
  }
}

/** The history says who closed it and whether a merge is scheduled, which nothing else does. */
export async function readHistory(client: ProviderClient, repo: RepoRef, number: number) {
  const { items } = await readPages(client, `${repoPath(repo)}/issues/${number}/timeline`, {
    ...paging,
    page: z.array(z.object({ type: z.string(), user }).nullable()).transform((rows) => rows.filter((row) => row !== null)),
  })
  const scheduling = items.findLast(({ type }) => type === 'pull_scheduled_merge' || type === 'pull_cancel_scheduled_merge')
  return {
    closedBy: toUser(items.findLast(({ type }) => type === 'close')?.user),
    autoMerge: scheduling?.type === 'pull_scheduled_merge',
  }
}

const CHECK_STATE: Record<string, Check['state']> = { success: 'passing', pending: 'pending', warning: 'passing', skipped: 'skipped' }

export const forgejoPulls: ReadingHost = {
  async repository(client, repo) {
    const { data } = await client.api(`/repositories/${encodeURIComponent(repo.hostId)}`)
    const row = parsed(
      client,
      z.object({ full_name: z.string(), html_url: z.string(), private: z.boolean(), default_branch: z.string().nullish() }),
      data,
    )
    return { name: row.full_name, url: client.ownUrl(row.html_url), private: row.private, defaultBranch: row.default_branch || null }
  },

  async changedPullRequests(client, repo, { since, limit, openOnly }) {
    const pulls: PullSummary[] = []
    let seen = 0
    for (let page = 1; pulls.length < limit && page <= 50; page++) {
      const response = await client.api(`${repoPath(repo)}/pulls`, { query: { state: openOnly ? 'open' : 'all', sort: 'recentupdate', limit: 50, page } })
      // One that cannot be read is null in the list.
      const all = parsed(client, z.array(pullRow.nullable()), response.data)
      const rows = all.filter((row) => row !== null)
      for (const row of rows) requireSame(client, repo, row.base.repo_id)
      const recent = rows.map((row) => toSummary(client, row)).filter(({ updatedAt }) => updatedAt >= since)
      pulls.push(...recent)
      seen += all.length
      const total = Number(response.headers['x-total-count'] ?? NaN)
      if (all.length === 0 || recent.length < rows.length || seen >= total) break
    }
    return { pulls: pulls.slice(0, limit), etag: null }
  },

  async pullRequest(client, repo, number) {
    const [{ data }, { reviews }, history] = await Promise.all([
      client.api(`${repoPath(repo)}/pulls/${number}`),
      readReviews(client, repo, number),
      readHistory(client, repo, number),
    ])
    const row = parsed(client, pullRow, data)
    requireSame(client, repo, row.base.repo_id)
    const base = toSummary(client, row)
    const requested = (row.requested_reviewers ?? []).map(({ id, login }) => ({ id: String(id), name: login }))
    const isOpen = base.state === 'open' || base.state === 'draft'
    // Forgejo keeps listing people who have already answered.
    const answered = new Set(reviews.map(({ author }) => author?.id))
    return {
      ...base,
      baseSha: row.base.sha,
      nodeId: null,
      description: row.body ?? '',
      additions: row.additions ?? null,
      deletions: row.deletions ?? null,
      changedFiles: row.changed_files ?? null,
      reviews,
      ...reviewersOf(requested.filter(({ id }) => !answered.has(id)), reviews, base.author),
      autoMerge: isOpen && history.autoMerge,
      endedBy: base.state === 'merged' ? toUser(row.merged_by) : base.state === 'closed' ? history.closedBy : null,
    }
  },

  async version(client, repo, number) {
    const row = parsed(client, pullRow, (await client.api(`${repoPath(repo)}/pulls/${number}`)).data)
    requireSame(client, repo, row.base.repo_id)
    return { headSha: row.head.sha, targetBranch: row.base.ref, baseSha: row.base.sha, updatedAt: new Date(row.updated_at) }
  },

  async checks(client, repo, headSha) {
    const { data } = await client.api(`${repoPath(repo)}/commits/${encodeURIComponent(headSha)}/status`, { query: { limit: 50 } })
    const rows = parsed(
      client,
      z.object({
        statuses: z.array(z.object({ context: z.string(), status: z.string(), target_url: z.string().nullish() })).nullish(),
      }),
      data,
    )
    const checks = (rows.statuses ?? []).map(
      (row): Check => ({
        name: row.context,
        state: CHECK_STATE[row.status] ?? 'failing',
        // Forgejo Actions gives a path on its own site.
        url: webUrl(row.target_url?.startsWith('/') ? new URL(row.target_url, client.baseUrl).href : row.target_url),
      }),
    )
    return { checks, state: checksStateOf(checks) }
  },

  async conversation(client, repo, number) {
    const path = repoPath(repo)
    const [pull, comments, found] = await Promise.all([
      client.api(`${path}/pulls/${number}`),
      client.api(`${path}/issues/${number}/comments`),
      readReviews(client, repo, number),
    ])
    const row = parsed(client, pullRow, pull.data)
    requireSame(client, repo, row.base.repo_id)
    const toComment = (item: z.infer<typeof comment>, id: string): Comment => ({
      id,
      author: toUser(item.user),
      isBot: false,
      body: item.body,
      createdAt: new Date(item.created_at),
      editedAt: item.updated_at === item.created_at ? null : new Date(item.updated_at),
      url: client.ownUrl(item.html_url),
    })

    // Line comments are listed per review. Those at the same place are one conversation.
    const withComments = found.items.filter((item) => (item.comments_count ?? 0) > 0 && item.state !== 'PENDING')
    const threads = new Map<string, Thread>()
    for (const { id } of withComments.slice(0, 50)) {
      const { data } = await client.api(`${path}/pulls/${number}/reviews/${id}/comments`)
      for (const item of parsed(client, z.array(lineComment), data)) {
        const side = item.position ? 'new' : 'old'
        const first = item.position || item.original_position || null
        const last = first === null ? null : first + (item.extra_lines_count ?? 0)
        const key = `${item.path}:${side}:${first}`
        const thread = threads.get(key) ?? {
          id: key,
          path: item.path,
          line: last,
          startLine: first === last ? null : first,
          side,
          isResolved: false,
          isOutdated: first === null,
          comments: [],
        }
        thread.comments.push(toComment(item, `review:${id}:${item.id}`))
        thread.isResolved ||= Boolean(item.resolver)
        threads.set(key, thread)
      }
    }
    for (const thread of threads.values()) thread.comments.sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime())
    return {
      description: row.body ?? '',
      comments: parsed(client, z.array(comment), comments.data).map((item) => toComment(item, `issue:${item.id}`)),
      reviews: found.reviews,
      threads: [...threads.values()],
      truncated: found.truncated || withComments.length > 50,
    }
  },

  async files(client, repo, number) {
    const path = `${repoPath(repo)}/pulls/${number}`
    try {
      const response = await client.request(`${client.apiUrl}${path}.diff`, { headers: { Accept: 'text/plain' }, text: true })
      if (response.status !== 200) throw client.failure(response)
      return { files: splitDiff(response.text), truncated: false, pages: 1 }
    } catch (error) {
      // Without a status there was no complete answer, most likely because the diff is too large.
      if (!(error instanceof ProviderError) || error.status !== null) throw error
    }
    const { items, truncated, pages } = await readPages(client, `${path}/files`, {
      ...paging,
      maxPages: 20,
      page: z.array(
        z.object({
          filename: z.string(),
          previous_filename: z.string().nullish(),
          status: z.string(),
          additions: z.number(),
          deletions: z.number(),
        }),
      ),
    })
    return {
      truncated,
      pages,
      files: items.map((file) => ({
        path: file.filename,
        previousPath: file.status === 'renamed' ? (file.previous_filename ?? null) : null,
        status: file.status === 'added' ? 'added' : file.status === 'deleted' ? 'removed' : file.status === 'renamed' ? 'renamed' : 'modified',
        additions: file.additions,
        deletions: file.deletions,
        patch: null,
      })),
    }
  },

  async choices(client, repo) {
    const [people, labels] = await Promise.all([
      client.api(`${repoPath(repo)}/reviewers`),
      readPages(client, `${repoPath(repo)}/labels`, { ...paging, page: z.array(z.object({ name: z.string() })) }),
    ])
    return {
      reviewers: parsed(client, z.array(z.object({ id: z.number(), login: z.string() })), people.data).map(({ id, login }) => ({ id: String(id), name: login })),
      labels: labels.items.map(({ name }) => name),
    }
  },

  async branches(client, repo) {
    const { items, truncated } = await readPages(client, `${repoPath(repo)}/branches`, { ...paging, page: z.array(z.object({ name: z.string() })) })
    return { branches: items.map(({ name }) => name), truncated }
  },

  async fileContents(client, repo, path, sha) {
    const file = path.split('/').map(encodeURIComponent).join('/')
    const response = await client.request(`${client.apiUrl}${repoPath(repo)}/raw/${file}?ref=${encodeURIComponent(sha)}`, { text: true })
    if (response.status === 404) return null
    if (response.status !== 200) throw client.failure(response)
    return response.text
  },
}
