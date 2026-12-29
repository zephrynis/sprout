/** Reading pull requests from GitHub: over REST, except review threads, which only GraphQL has. */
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
} from '../code-host.ts'
import { readPages } from '../pages.ts'

/** GitHub repeats the repository's details for every pull request, so larger pages could pass the size limit. */
const PAGE = 50

const user = z.object({ id: z.number(), login: z.string(), type: z.string().optional() }).nullish()
const branch = z.object({ ref: z.string(), sha: z.string(), repo: z.object({ id: z.number() }).nullish() })
const summary = z.object({
  number: z.number(),
  node_id: z.string(),
  title: z.string(),
  html_url: z.string(),
  state: z.string(),
  draft: z.boolean().nullish(),
  user,
  head: branch,
  base: branch,
  labels: z.array(z.object({ name: z.string() })),
  created_at: z.string(),
  updated_at: z.string(),
  merged_at: z.string().nullish(),
  closed_at: z.string().nullish(),
})
const detail = summary.extend({
  body: z.string().nullish(),
  additions: z.number(),
  deletions: z.number(),
  changed_files: z.number(),
  requested_reviewers: z.array(z.object({ id: z.number(), login: z.string() })).nullish(),
  requested_teams: z.array(z.object({ id: z.number(), name: z.string() })).nullish(),
  auto_merge: z.unknown().optional(),
  merged_by: user,
  stack: z.object({ base: z.object({ ref: z.string() }) }).nullish(),
})
const review = z.object({
  id: z.number(),
  user,
  body: z.string().nullish(),
  state: z.string(),
  submitted_at: z.string().nullish(),
  author_association: z.string().nullish(),
})
const issueComment = z.object({
  id: z.number(),
  user,
  body: z.string().nullish(),
  created_at: z.string(),
  updated_at: z.string(),
  html_url: z.string(),
  author_association: z.string().nullish(),
})

const actor = z.object({ __typename: z.string(), login: z.string(), databaseId: z.number().nullish() }).nullish()
const threads = z.object({
  repository: z.object({
    databaseId: z.number(),
    pullRequest: z.object({
      reviewThreads: z.object({
        pageInfo: z.object({ hasNextPage: z.boolean(), endCursor: z.string().nullish() }),
        nodes: z.array(
          z.object({
            id: z.string(),
            path: z.string(),
            line: z.number().nullish(),
            startLine: z.number().nullish(),
            diffSide: z.string(),
            isResolved: z.boolean(),
            isOutdated: z.boolean(),
            comments: z.object({
              nodes: z.array(
                z.object({
                  fullDatabaseId: z.union([z.string(), z.number()]),
                  author: actor,
                  body: z.string(),
                  createdAt: z.string(),
                  lastEditedAt: z.string().nullish(),
                  url: z.string(),
                  pullRequestReview: z.object({ fullDatabaseId: z.union([z.string(), z.number()]).nullish() }).nullish(),
                  authorAssociation: z.string().nullish(),
                }),
              ),
            }),
          }),
        ),
      }),
    }),
  }),
})

const THREADS = `query($owner: String!, $name: String!, $number: Int!, $after: String) {
  repository(owner: $owner, name: $name) {
    databaseId
    pullRequest(number: $number) {
      reviewThreads(first: 50, after: $after) {
        pageInfo { hasNextPage endCursor }
        nodes {
          id path line startLine diffSide isResolved isOutdated
          comments(first: 100) {
            nodes {
              fullDatabaseId body createdAt lastEditedAt url authorAssociation pullRequestReview { fullDatabaseId }
              author { __typename login ... on User { databaseId } ... on Bot { databaseId } }
            }
          }
        }
      }
    }
  }
}`

export const repoPath = ({ name }: RepoRef) => `/repos/${name.split('/').map(encodeURIComponent).join('/')}`
export const ownerAndName = ({ name }: RepoRef) => ({ owner: name.split('/')[0], name: name.split('/').slice(1).join('/') })

/** Reads an answer, or says that it is not what GitHub normally sends. */
export function parsed<T>(client: ProviderClient, schema: z.ZodType<T>, data: unknown): T {
  const result = schema.safeParse(data)
  if (!result.success) throw client.unexpected()
  return result.data
}

/** On github.com beside the REST API, on an Enterprise Server at /api/graphql instead of /api/v3. */
export const graphqlAddress = ({ apiUrl }: ProviderClient) => (apiUrl.endsWith('/api/v3') ? apiUrl.replace(/v3$/, 'graphql') : `${apiUrl}/graphql`)

/**
 * Asks GitHub's GraphQL API, which answers most problems with a 200. A refusal becomes the error
 * the REST API would have given, so callers need to know only one kind.
 */
export async function graphql<T>(client: ProviderClient, schema: z.ZodType<T>, query: string, variables: object, isWrite = false): Promise<T> {
  const response = await client.request(graphqlAddress(client), { method: 'POST', json: { query, variables }, isRead: !isWrite })
  if (response.status !== 200) throw client.failure(response)
  const { data, errors } = parsed(
    client,
    z.object({ data: z.unknown().optional(), errors: z.array(z.object({ type: z.string().nullish() })).nullish() }),
    response.data,
  )
  if (errors?.length) {
    const types = errors.map(({ type }) => type)
    if (types.includes('RATE_LIMITED')) throw client.failure({ ...response, status: 429 })
    throw client.failure({ ...response, status: types.includes('NOT_FOUND') ? 404 : types.includes('FORBIDDEN') ? 403 : 422 })
  }
  return parsed(client, schema, data)
}

const toUser = (row: z.infer<typeof user>): HostUser | null => (row ? { id: String(row.id), name: row.login } : null)

/** The repository was renamed and something else now has its name: act as if it is gone. */
export function requireSame(client: ProviderClient, repo: RepoRef, id: number | undefined) {
  if (String(id) !== repo.hostId) throw new ProviderError('unavailable', `${client.provider.name} answered with an error (404).`, 404)
}

function toSummary(client: ProviderClient, row: z.infer<typeof summary>): PullSummary {
  return {
    number: row.number,
    title: row.title,
    url: client.ownUrl(row.html_url),
    state: row.merged_at ? 'merged' : row.state !== 'open' ? 'closed' : row.draft ? 'draft' : 'open',
    author: toUser(row.user),
    sourceBranch: row.head.ref,
    targetBranch: row.base.ref,
    headSha: row.head.sha,
    labels: row.labels.map((label) => label.name),
    openedAt: new Date(row.created_at),
    updatedAt: new Date(row.updated_at),
    mergedAt: dateOrNull(row.merged_at),
    closedAt: dateOrNull(row.closed_at),
  }
}

/** Whether GitHub says that someone has no part in the repository. Apps do: someone there has installed them. */
const isOutsider = (association: string | null | undefined, isBot: boolean) =>
  Boolean(association) && !isBot && !['OWNER', 'MEMBER', 'COLLABORATOR'].includes(association!)

const VERDICT: Record<string, Review['verdict']> = {
  APPROVED: 'approved',
  CHANGES_REQUESTED: 'changes_requested',
  COMMENTED: 'commented',
}

async function readReviews(client: ProviderClient, repo: RepoRef, number: number): Promise<{ reviews: Review[]; truncated: boolean }> {
  const { items, truncated } = await readPages(client, `${repoPath(repo)}/pulls/${number}/reviews`, {
    size: ['per_page', 100],
    page: z.array(review),
  })
  return {
    truncated,
    // Pending ones are someone's own drafts, and dismissed ones no longer count.
    reviews: items.flatMap((row) =>
      VERDICT[row.state] && row.submitted_at
        ? [
            {
              ...{ id: String(row.id), author: toUser(row.user), verdict: VERDICT[row.state], body: row.body ?? '', at: new Date(row.submitted_at) },
              isOutsider: isOutsider(row.author_association, row.user?.type === 'Bot'),
            },
          ]
        : [],
    ),
  }
}

/** Closing leaves no name on a pull request, but its issue has one. Only for telling people, so it may fail. */
async function closedBy(client: ProviderClient, repo: RepoRef, number: number) {
  const response = await client.request(`${client.apiUrl}${repoPath(repo)}/issues/${number}`)
  return toUser(z.object({ closed_by: user }).safeParse(response.data).data?.closed_by)
}

export const CHECK_STATE: Record<string, Check['state']> = { success: 'passing', neutral: 'skipped', skipped: 'skipped' }

export const githubPulls: ReadingHost = {
  async repository(client, repo) {
    const { data } = await client.api(repoPath(repo))
    const row = parsed(
      client,
      z.object({ id: z.number(), full_name: z.string(), html_url: z.string(), private: z.boolean(), default_branch: z.string().nullish() }),
      data,
    )
    requireSame(client, repo, row.id)
    return { name: row.full_name, url: client.ownUrl(row.html_url), private: row.private, defaultBranch: row.default_branch ?? null }
  },

  async changedPullRequests(client, repo, { since, limit, etag, openOnly }) {
    const pulls: PullSummary[] = []
    let newEtag: string | null = null
    for (let page = 1; pulls.length < limit; page++) {
      const response = await client.request(
        `${client.apiUrl}${repoPath(repo)}/pulls?state=${openOnly ? 'open' : 'all'}&sort=updated&direction=desc&per_page=${PAGE}&page=${page}`,
        // An unchanged first page costs nothing against GitHub's limit.
        { headers: page === 1 && etag ? { 'If-None-Match': etag } : {} },
      )
      if (response.status === 304) return { pulls: null, etag: etag ?? null }
      if (response.status !== 200) throw client.failure(response)
      if (page === 1) newEtag = typeof response.headers.etag === 'string' ? response.headers.etag : null
      const rows = parsed(client, z.array(summary), response.data)
      for (const row of rows) requireSame(client, repo, row.base.repo?.id)
      const recent = rows.map((row) => toSummary(client, row)).filter(({ updatedAt }) => updatedAt >= since)
      pulls.push(...recent)
      if (rows.length < PAGE || recent.length < rows.length) break
    }
    return { pulls: pulls.slice(0, limit), etag: newEtag }
  },

  async pullRequest(client, repo, number) {
    const [{ data }, { reviews }] = await Promise.all([
      client.api(`${repoPath(repo)}/pulls/${number}`),
      readReviews(client, repo, number),
    ])
    const row = parsed(client, detail, data)
    requireSame(client, repo, row.base.repo?.id)
    const base = toSummary(client, row)
    const requested = [
      ...(row.requested_reviewers ?? []).map(({ id, login }) => ({ id: String(id), name: login })),
      ...(row.requested_teams ?? []).map(({ id, name }) => ({ id: `team:${id}`, name })),
    ]
    return {
      ...base,
      baseSha: row.base.sha,
      nodeId: row.node_id,
      description: row.body ?? '',
      additions: row.additions,
      deletions: row.deletions,
      changedFiles: row.changed_files,
      reviews,
      ...reviewersOf(requested, reviews, base.author),
      autoMerge: Boolean(row.auto_merge),
      stackBase: row.stack?.base.ref,
      endedBy: base.state === 'merged' ? toUser(row.merged_by) : base.state === 'closed' ? await closedBy(client, repo, number) : null,
    }
  },

  async version(client, repo, number) {
    const { data } = await client.api(`${repoPath(repo)}/pulls/${number}`)
    const row = parsed(client, z.object({ head: branch, base: branch, updated_at: z.string() }), data)
    requireSame(client, repo, row.base.repo?.id)
    return { headSha: row.head.sha, targetBranch: row.base.ref, baseSha: row.base.sha, updatedAt: new Date(row.updated_at) }
  },

  async checks(client, repo, headSha) {
    const commit = `${client.apiUrl}${repoPath(repo)}/commits/${encodeURIComponent(headSha)}`
    const runsPage = async (page: number) => client.request(`${commit}/check-runs?per_page=100&page=${page}`)
    const [first, statuses] = await Promise.all([runsPage(1), client.request(`${commit}/status?per_page=100`)])
    for (const response of [first, statuses]) {
      // A token may be allowed to read only one of the two. Being told to wait is something else.
      const refused = [403, 404].includes(response.status) && client.failure(response).retryAt === null
      if (response.status !== 200 && !refused) throw client.failure(response)
    }
    const checks: Check[] = []
    if (first.status === 200) {
      const runs = z.object({
        total_count: z.number(),
        check_runs: z.array(
          z.object({ name: z.string(), status: z.string(), conclusion: z.string().nullish(), details_url: z.string().nullish(), html_url: z.string().nullish() }),
        ),
      })
      const { total_count, check_runs } = parsed(client, runs, first.data)
      for (let page = 2; check_runs.length < total_count && page <= 5; page++) {
        const next = await runsPage(page)
        if (next.status !== 200) throw client.failure(next)
        check_runs.push(...parsed(client, runs, next.data).check_runs)
      }
      for (const run of check_runs) {
        checks.push({
          name: run.name,
          state: run.status !== 'completed' ? 'pending' : (CHECK_STATE[run.conclusion ?? ''] ?? 'failing'),
          url: webUrl(run.html_url ?? run.details_url),
        })
      }
    }
    if (statuses.status === 200) {
      const rows = parsed(
        client,
        z.object({ statuses: z.array(z.object({ context: z.string(), state: z.string(), target_url: z.string().nullish() })) }),
        statuses.data,
      )
      for (const row of rows.statuses) {
        checks.push({
          name: row.context,
          state: row.state === 'success' ? 'passing' : row.state === 'pending' ? 'pending' : 'failing',
          url: webUrl(row.target_url),
        })
      }
    }
    const state = checksStateOf(checks)
    // What cannot be read could be failing, so do not claim that all is well.
    const isPartial = first.status !== 200 || statuses.status !== 200
    return { checks, state: isPartial && state !== 'failing' ? 'unknown' : state }
  },

  async conversation(client, repo, number) {
    const path = repoPath(repo)
    const [pull, comments, { reviews, truncated }] = await Promise.all([
      client.api(`${path}/pulls/${number}`),
      readPages(client, `${path}/issues/${number}/comments`, { size: ['per_page', 100], page: z.array(issueComment) }),
      readReviews(client, repo, number),
    ])
    const row = parsed(client, z.object({ body: z.string().nullish(), base: branch }), pull.data)
    requireSame(client, repo, row.base.repo?.id)
    const found: Thread[] = []
    let after: string | null = null
    let more = true
    for (let page = 0; more && page < 10; page++) {
      const answer: z.infer<typeof threads> = await graphql(client, threads, THREADS, { ...ownerAndName(repo), number, after })
      const list = answer.repository.pullRequest.reviewThreads
      for (const thread of list.nodes) {
        found.push({
          id: thread.id,
          path: thread.path,
          line: thread.line ?? null,
          startLine: thread.startLine ?? null,
          side: thread.diffSide === 'LEFT' ? 'old' : 'new',
          isResolved: thread.isResolved,
          isOutdated: thread.isOutdated,
          comments: thread.comments.nodes.map((comment) => ({
            id: `review:${comment.fullDatabaseId}`,
            author: comment.author ? { id: String(comment.author.databaseId ?? comment.author.login), name: comment.author.login } : null,
            isBot: comment.author?.__typename === 'Bot',
            reviewId: comment.pullRequestReview?.fullDatabaseId ? String(comment.pullRequestReview.fullDatabaseId) : null,
            body: comment.body,
            createdAt: new Date(comment.createdAt),
            editedAt: dateOrNull(comment.lastEditedAt),
            url: client.ownUrl(comment.url),
            isOutsider: isOutsider(comment.authorAssociation, comment.author?.__typename === 'Bot'),
          })),
        })
      }
      more = list.pageInfo.hasNextPage
      after = list.pageInfo.endCursor ?? null
    }
    return {
      description: row.body ?? '',
      reviews,
      threads: found,
      truncated: truncated || comments.truncated || more,
      comments: comments.items.map(
        (comment): Comment => ({
          id: `issue:${comment.id}`,
          author: toUser(comment.user),
          isBot: comment.user?.type === 'Bot',
          body: comment.body ?? '',
          createdAt: new Date(comment.created_at),
          editedAt: comment.updated_at === comment.created_at ? null : new Date(comment.updated_at),
          url: client.ownUrl(comment.html_url),
          isOutsider: isOutsider(comment.author_association, comment.user?.type === 'Bot'),
        }),
      ),
    }
  },

  async files(client, repo, number, expected) {
    const { items, truncated, pages } = await readPages(client, `${repoPath(repo)}/pulls/${number}/files`, {
      size: ['per_page', PAGE],
      maxPages: 20,
      expected,
      page: z.array(
        z.object({
          filename: z.string(),
          previous_filename: z.string().nullish(),
          status: z.string(),
          additions: z.number(),
          deletions: z.number(),
          patch: z.string().nullish(),
        }),
      ),
    })
    return {
      truncated,
      pages,
      files: items.map((file) => ({
        path: file.filename,
        previousPath: file.status === 'renamed' ? (file.previous_filename ?? null) : null,
        status: file.status === 'added' || file.status === 'removed' || file.status === 'renamed' ? file.status : file.status === 'copied' ? 'added' : 'modified',
        additions: file.additions,
        deletions: file.deletions,
        patch: file.patch || null,
      })),
    }
  },

  async choices(client, repo) {
    const [people, labels] = await Promise.all([
      readPages(client, `${repoPath(repo)}/assignees`, { size: ['per_page', 100], maxPages: 5, page: z.array(z.object({ id: z.number(), login: z.string() })) }),
      readPages(client, `${repoPath(repo)}/labels`, { size: ['per_page', 100], maxPages: 5, page: z.array(z.object({ name: z.string() })) }),
    ])
    return { reviewers: people.items.map(({ id, login }) => ({ id: String(id), name: login })), labels: labels.items.map(({ name }) => name) }
  },

  async branches(client, repo) {
    const { items, truncated } = await readPages(client, `${repoPath(repo)}/branches`, { size: ['per_page', 100], page: z.array(z.object({ name: z.string() })) })
    return { branches: items.map(({ name }) => name), truncated }
  },

  async fileContents(client, repo, path, sha) {
    const file = path.split('/').map(encodeURIComponent).join('/')
    const response = await client.request(`${client.apiUrl}${repoPath(repo)}/contents/${file}?ref=${encodeURIComponent(sha)}`, {
      headers: { Accept: 'application/vnd.github.raw+json' },
      text: true,
    })
    if (response.status === 404) return null
    if (response.status !== 200) throw client.failure(response)
    return response.text
  },
}

/** Checks often live on another site, so any web address will do. Nothing that could run a script. */
export function webUrl(value: string | null | undefined) {
  const url = value ? URL.parse(value) : null
  return url && ['https:', 'http:'].includes(url.protocol) ? url.href : null
}
