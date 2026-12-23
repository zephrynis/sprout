/** Reading merge requests from GitLab. */
import { z } from 'zod'
import type { ProviderClient } from '../client.ts'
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
} from '../code-host.ts'
import { readPages } from '../pages.ts'
import { parsed, webUrl } from './github-pulls.ts'

const user = z.object({ id: z.number(), username: z.string(), bot: z.boolean().optional() }).nullish()
export const mergeRequest = z.object({
  iid: z.number(),
  title: z.string(),
  description: z.string().nullish(),
  web_url: z.string(),
  state: z.string(),
  draft: z.boolean().nullish(),
  author: user,
  source_branch: z.string(),
  target_branch: z.string(),
  sha: z.string().nullish(),
  diff_refs: z.object({ base_sha: z.string().nullish(), start_sha: z.string().nullish() }).nullish(),
  labels: z.array(z.string()),
  created_at: z.string(),
  updated_at: z.string(),
  merged_at: z.string().nullish(),
  closed_at: z.string().nullish(),
  reviewers: z.array(z.object({ id: z.number(), username: z.string() })).nullish(),
  merge_when_pipeline_succeeds: z.boolean().nullish(),
  merge_user: user,
  merged_by: user,
  closed_by: user,
})
const position = z.object({
  head_sha: z.string().nullish(),
  old_path: z.string().nullish(),
  new_path: z.string().nullish(),
  old_line: z.number().nullish(),
  new_line: z.number().nullish(),
  line_range: z
    .object({ start: z.object({ old_line: z.number().nullish(), new_line: z.number().nullish() }).nullish() })
    .nullish(),
})
export const note = z.object({
  id: z.number(),
  body: z.string(),
  author: user,
  created_at: z.string(),
  updated_at: z.string(),
  system: z.boolean(),
  resolvable: z.boolean().nullish(),
  resolved: z.boolean().nullish(),
  position: position.nullish(),
})

export const projectPath = ({ hostId }: RepoRef) => `/projects/${encodeURIComponent(hostId)}`
export const mergeRequestPath = (repo: RepoRef, number: number) => `${projectPath(repo)}/merge_requests/${number}`

const toUser = (row: z.infer<typeof user>): HostUser | null => (row ? { id: String(row.id), name: row.username } : null)

function toSummary(client: ProviderClient, row: z.infer<typeof mergeRequest>): PullSummary {
  return {
    number: row.iid,
    title: row.title,
    url: client.ownUrl(row.web_url),
    // "locked" is the moment while it is being merged.
    state: row.state === 'merged' ? 'merged' : row.state === 'closed' ? 'closed' : row.draft ? 'draft' : 'open',
    author: toUser(row.author),
    sourceBranch: row.source_branch,
    targetBranch: row.target_branch,
    headSha: row.sha ?? '',
    labels: row.labels,
    openedAt: new Date(row.created_at),
    updatedAt: new Date(row.updated_at),
    mergedAt: dateOrNull(row.merged_at),
    closedAt: dateOrNull(row.closed_at),
  }
}

const baseOf = ({ diff_refs: refs }: z.infer<typeof mergeRequest>) => `${refs?.base_sha ?? ''} ${refs?.start_sha ?? ''}`

const CHECK_STATE: Record<string, Check['state']> = {
  success: 'passing',
  failed: 'failing',
  canceled: 'failing',
  skipped: 'skipped',
  manual: 'skipped',
}

/**
 * GitLab keeps each person's present verdict rather than a list of reviews. The commit is part of
 * the id, so that approving again after a push counts as something new.
 */
async function readReviews(client: ProviderClient, repo: RepoRef, row: z.infer<typeof mergeRequest>): Promise<Review[]> {
  const path = mergeRequestPath(repo, row.iid)
  const [approvals, reviewers] = await Promise.all([
    client.api(`${path}/approvals`),
    client.request(`${client.apiUrl}${path}/reviewers`),
  ])
  const at = new Date(row.updated_at)
  const reviews: Review[] = parsed(
    client,
    z.object({ approved_by: z.array(z.object({ user, approved_at: z.string().nullish() })).nullish() }),
    approvals.data,
  ).approved_by?.map((approval) => ({
    id: `approved-${approval.user?.id}-${row.sha}`,
    author: toUser(approval.user),
    verdict: 'approved' as const,
    body: '',
    at: dateOrNull(approval.approved_at) ?? at,
  })) ?? []
  // Servers before 13.8 do not have this list, and then only approvals are known.
  if (reviewers.status !== 200 && reviewers.status !== 404) throw client.failure(reviewers)
  const states = z.array(z.object({ user, state: z.string() })).safeParse(reviewers.data).data ?? []
  for (const { user: person, state } of states) {
    const verdict = state === 'requested_changes' ? 'changes_requested' : state === 'reviewed' ? 'commented' : null
    if (verdict) reviews.push({ id: `${state}-${person?.id}-${row.sha}`, author: toUser(person), verdict, body: '', at })
  }
  return reviews
}

export const gitlabPulls: ReadingHost = {
  async repository(client, repo) {
    const { data } = await client.api(projectPath(repo))
    const row = parsed(
      client,
      z.object({ path_with_namespace: z.string(), web_url: z.string(), visibility: z.string().nullish(), default_branch: z.string().nullish() }),
      data,
    )
    return {
      name: row.path_with_namespace,
      url: client.ownUrl(row.web_url),
      private: row.visibility !== 'public',
      defaultBranch: row.default_branch ?? null,
    }
  },

  async changedPullRequests(client, repo, { since, limit, openOnly }) {
    const { items } = await readPages(client, `${projectPath(repo)}/merge_requests`, {
      query: { scope: 'all', state: openOnly ? 'opened' : 'all', order_by: 'updated_at', sort: 'desc', updated_after: since.toISOString() },
      size: ['per_page', 50],
      maxPages: Math.ceil(limit / 50),
      page: z.array(mergeRequest),
    })
    return { pulls: items.slice(0, limit).map((row) => toSummary(client, row)), etag: null }
  },

  async pullRequest(client, repo, number) {
    const { data } = await client.api(mergeRequestPath(repo, number))
    const row = parsed(client, mergeRequest, data)
    const base = toSummary(client, row)
    const reviews = await readReviews(client, repo, row)
    const answered = new Set(reviews.map(({ author }) => author?.id))
    const requested = (row.reviewers ?? [])
      .map(({ id, username }) => ({ id: String(id), name: username }))
      .filter(({ id }) => !answered.has(id))
    return {
      ...base,
      baseSha: baseOf(row),
      nodeId: null,
      description: row.description ?? '',
      additions: null,
      deletions: null,
      changedFiles: null,
      reviews,
      ...reviewersOf(requested, reviews, base.author),
      autoMerge: base.state === 'open' && Boolean(row.merge_when_pipeline_succeeds),
      endedBy: base.state === 'merged' ? toUser(row.merge_user ?? row.merged_by) : base.state === 'closed' ? toUser(row.closed_by) : null,
    }
  },

  async version(client, repo, number) {
    const row = parsed(client, mergeRequest, (await client.api(mergeRequestPath(repo, number))).data)
    return { headSha: row.sha ?? '', targetBranch: row.target_branch, baseSha: baseOf(row), updatedAt: new Date(row.updated_at) }
  },

  async checks(client, repo, headSha) {
    if (!headSha) return { state: 'none', checks: [] }
    // Holds the jobs of GitLab's own pipelines as well as what other systems reported.
    const { items } = await readPages(client, `${projectPath(repo)}/repository/commits/${encodeURIComponent(headSha)}/statuses`, {
      size: ['per_page', 100],
      maxPages: 5,
      page: z.array(z.object({ name: z.string(), status: z.string(), target_url: z.string().nullish(), allow_failure: z.boolean().nullish() })),
    })
    const checks = items.map(
      (row): Check => ({
        name: row.name,
        state: row.status === 'failed' && row.allow_failure ? 'skipped' : (CHECK_STATE[row.status] ?? 'pending'),
        url: webUrl(row.target_url),
      }),
    )
    return { checks, state: checksStateOf(checks) }
  },

  async conversation(client, repo, number) {
    const path = mergeRequestPath(repo, number)
    const [pull, discussions] = await Promise.all([
      client.api(path),
      readPages(client, `${path}/discussions`, {
        size: ['per_page', 100],
        page: z.array(z.object({ id: z.string(), notes: z.array(note) })),
      }),
    ])
    const row = parsed(client, mergeRequest, pull.data)
    const comments: Comment[] = []
    const threads: Thread[] = []
    for (const { id, notes } of discussions.items) {
      const written = notes.filter(({ system }) => !system)
      if (written.length === 0) continue
      const all = written.map(
        (item): Comment => ({
          id: `${id}:${item.id}`,
          author: toUser(item.author),
          isBot: item.author?.bot ?? false,
          body: item.body,
          createdAt: new Date(item.created_at),
          editedAt: item.updated_at === item.created_at ? null : new Date(item.updated_at),
          url: client.ownUrl(`${row.web_url}#note_${item.id}`),
        }),
      )
      const at = written[0].position
      if (!at) {
        comments.push(...all)
        continue
      }
      const side = at.new_line ? 'new' : 'old'
      const isOutdated = at.head_sha !== row.sha
      const start = side === 'new' ? at.line_range?.start?.new_line : at.line_range?.start?.old_line
      const line = (side === 'new' ? at.new_line : at.old_line) ?? null
      threads.push({
        id,
        path: (side === 'new' ? at.new_path : at.old_path) ?? '',
        line: isOutdated ? null : line,
        startLine: isOutdated || start === line ? null : (start ?? null),
        side,
        isResolved: written.some(({ resolvable }) => resolvable) && written.every(({ resolvable, resolved }) => !resolvable || resolved),
        isOutdated,
        comments: all,
      })
    }
    return {
      description: row.description ?? '',
      comments,
      threads,
      reviews: await readReviews(client, repo, row),
      truncated: discussions.truncated,
    }
  },

  async files(client, repo, number, expected) {
    const { items, truncated, pages } = await readPages(client, `${mergeRequestPath(repo, number)}/diffs`, {
      size: ['per_page', 50],
      maxPages: 20,
      expected,
      page: z.array(
        z.object({
          old_path: z.string(),
          new_path: z.string(),
          new_file: z.boolean(),
          renamed_file: z.boolean(),
          deleted_file: z.boolean(),
          diff: z.string(),
        }),
      ),
    })
    return {
      truncated,
      pages,
      files: items.map((file) => {
        const start = file.diff.search(/^@@ /m)
        const patch = start === -1 ? null : file.diff.slice(start).replace(/\n$/, '')
        const lines = patch?.split('\n') ?? []
        return {
          path: file.new_path,
          previousPath: file.renamed_file ? file.old_path : null,
          status: file.new_file ? 'added' : file.deleted_file ? 'removed' : file.renamed_file ? 'renamed' : 'modified',
          additions: lines.filter((line) => line.startsWith('+')).length,
          deletions: lines.filter((line) => line.startsWith('-')).length,
          patch,
        }
      }),
    }
  },

  async choices(client, repo) {
    const [people, labels] = await Promise.all([
      readPages(client, `${projectPath(repo)}/members/all`, { size: ['per_page', 100], maxPages: 5, page: z.array(z.object({ id: z.number(), username: z.string() })) }),
      readPages(client, `${projectPath(repo)}/labels`, { size: ['per_page', 100], maxPages: 5, page: z.array(z.object({ name: z.string() })) }),
    ])
    return { reviewers: people.items.map(({ id, username }) => ({ id: String(id), name: username })), labels: labels.items.map(({ name }) => name) }
  },

  async branches(client, repo) {
    const { items, truncated } = await readPages(client, `${projectPath(repo)}/repository/branches`, { size: ['per_page', 100], page: z.array(z.object({ name: z.string() })) })
    return { branches: items.map(({ name }) => name), truncated }
  },

  async fileContents(client, repo, path, sha) {
    const response = await client.request(
      `${client.apiUrl}${projectPath(repo)}/repository/files/${encodeURIComponent(path)}/raw?ref=${encodeURIComponent(sha)}`,
      { text: true },
    )
    if (response.status === 404) return null
    if (response.status !== 200) throw client.failure(response)
    return response.text
  },
}
