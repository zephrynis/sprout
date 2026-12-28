/**
 * What GitHub is asked when an agent publishes. See docs/agents-publishing.md. Merging, approving and
 * marking ready are missing on purpose, and have to stay so.
 */
import { z } from 'zod'
import type { ActorClient } from '../actor.ts'
import { type ProviderClient, ProviderError, type RequestOptions } from '../client.ts'
import type { RepoRef } from '../code-host.ts'
import { graphql, graphqlAddress, ownerAndName, parsed, repoPath, requireSame } from './github-pulls.ts'

/** A pull request, as far as it matters for whether an agent may go on with its branch. */
export interface AgentPull {
  number: number
  state: 'open' | 'merged' | 'closed'
  isDraft: boolean
  autoMerge: boolean
  isQueued: boolean
  title: string
  description: string
  source: string
  /** Null if the repository it comes from is gone. A fork has another one than the target. */
  sourceRepositoryId: string | null
  target: string
  authorId: string | null
}

export interface PublishingHost {
  repository(client: ProviderClient, repo: RepoRef): Promise<{
    name: string
    /** Something says that it is public. For being careful with what goes there. */
    isPublic: boolean
    /** Everything says that it is public, and nothing is missing. For what may only be done where that is so. */
    isSurelyPublic: boolean
    canWrite: boolean
    /** True only when GitHub explicitly rules out a fork. */
    original: boolean
    forkCount: number | undefined
    /** As it is now: people can make any branch the default one. Null if GitHub does not say. */
    defaultBranch: string | null
  }>
  /** The commit a branch is at, or null if there is none of that name. */
  branchCommit(client: ProviderClient, repo: RepoRef, branch: string): Promise<string | null>
  /**
   * Whether there are any rules about who may change a branch that is there, of the older kind or in a
   * ruleset. GitHub lets some people past them, so that it takes a push does not show that there are none.
   */
  isProtected(client: ProviderClient, repo: RepoRef, branch: string): Promise<boolean>
  /** Every pull request into this repository that was ever opened from branches of this name, forks included, newest first. */
  pullsFrom(client: ProviderClient, repo: RepoRef, branch: string): Promise<AgentPull[]>
  /** The open ones that go into it. */
  pullsInto(client: ProviderClient, repo: RepoRef, branch: string): Promise<AgentPull[]>
  /** Always a draft. Returns its number. */
  openDraft(actor: ActorClient, repo: RepoRef, pull: { title: string; description: string; source: string; target: string }): Promise<number>
  edit(actor: ActorClient, repo: RepoRef, number: number, changes: { title?: string; description?: string; target?: string }): Promise<void>
  /** Where git pushes to. */
  gitUrl(client: ProviderClient, name: string): string
  /** Where people open a pull request. */
  pullUrl(client: ProviderClient, name: string, number: number): string
  /**
   * Which of the requests above this is: one that only reads, one of the two that change something, or
   * null for any other. `actForRun` sends no other, so nothing else that takes an actor, such as merging,
   * works with the one it gives. Decided from what would be sent, and never from `isRead`.
   */
  kindOf(client: ProviderClient, repo: RepoRef, address: string, options: RequestOptions): 'read' | 'write' | null
}

const pull = z.object({
  number: z.number(),
  state: z.enum(['OPEN', 'MERGED', 'CLOSED']),
  isDraft: z.boolean(),
  isInMergeQueue: z.boolean(),
  autoMergeRequest: z.unknown(),
  title: z.string(),
  body: z.string(),
  headRefName: z.string(),
  headRepository: z.object({ databaseId: z.number() }).nullish(),
  baseRefName: z.string(),
  author: z.object({ databaseId: z.number().nullish() }).nullish(),
})

const PULLS = (which: string) => `query($owner: String!, $name: String!, $branch: String!) {
  repository(owner: $owner, name: $name) {
    databaseId
    pullRequests(${which}, first: 100, orderBy: { field: CREATED_AT, direction: DESC }) {
      pageInfo { hasNextPage }
      nodes {
        number state isDraft isInMergeQueue autoMergeRequest { enabledAt } title body
        headRefName headRepository { databaseId } baseRefName
        author { ... on User { databaseId } ... on Bot { databaseId } }
      }
    }
  }
}`

const PULLS_FROM = PULLS('headRefName: $branch')
const PULLS_INTO = PULLS('baseRefName: $branch, states: OPEN')

async function readPulls(client: ProviderClient, repo: RepoRef, query: string, branch: string): Promise<AgentPull[]> {
  const answer = z.object({
    repository: z.object({
      databaseId: z.number(),
      pullRequests: z.object({ pageInfo: z.object({ hasNextPage: z.boolean() }), nodes: z.array(pull) }),
    }),
  })
  const { repository } = await graphql(client, answer, query, { ...ownerAndName(repo), branch })
  requireSame(client, repo, repository.databaseId)
  const { nodes, pageInfo } = repository.pullRequests
  // One that is not shown could be the one that matters.
  if (pageInfo.hasNextPage) throw new ProviderError('unavailable', `${branch} has too many pull requests to look at them all.`)
  return nodes.map((row) => ({
    number: row.number,
    state: ({ OPEN: 'open', MERGED: 'merged', CLOSED: 'closed' } as const)[row.state],
    isDraft: row.isDraft,
    autoMerge: Boolean(row.autoMergeRequest),
    isQueued: row.isInMergeQueue,
    title: row.title,
    description: row.body,
    source: row.headRefName,
    sourceRepositoryId: row.headRepository ? String(row.headRepository.databaseId) : null,
    target: row.baseRefName,
    authorId: row.author?.databaseId ? String(row.author.databaseId) : null,
  }))
}

/**
 * Why GitHub did not open a draft, in words of our own: its answer can repeat what was sent. The texts are
 * GitHub's as they are today. If they change, only the explanation gets worse.
 */
function whyNoDraft(data: unknown) {
  const said = JSON.stringify(z.object({ message: z.unknown(), errors: z.unknown() }).partial().safeParse(data).data ?? {})
  if (/No commits between/i.test(said)) return 'It has nothing that the target does not have already.'
  if (/pull request already exists/i.test(said)) return 'GitHub says that there is one already.'
  if (/draft pull requests are not supported/i.test(said)) return 'Drafts are not available for this repository.'
  if (/"field":"(head|base)"/.test(said)) return 'GitHub does not find one of the two branches.'
  return 'Drafts may not be available for this repository.'
}

export const githubPublishing: PublishingHost = {
  async repository(client, repo) {
    const { data } = await client.api(repoPath(repo))
    const row = parsed(
      client,
      z.object({
        id: z.number(),
        full_name: z.string(),
        private: z.boolean(),
        /** Older Enterprise Servers leave it out. */
        visibility: z.string().optional(),
        archived: z.boolean().optional(),
        fork: z.boolean().optional(),
        forks_count: z.number().int().nonnegative().optional(),
        default_branch: z.string().nullish(),
        permissions: z.object({ push: z.boolean() }).optional(),
      }),
      data,
    )
    requireSame(client, repo, row.id)
    return {
      name: row.full_name,
      // Whether to be careful, so it counts as public as soon as anything says so.
      isPublic: !row.private || row.visibility === 'public',
      isSurelyPublic: !row.private && row.visibility === 'public',
      canWrite: row.permissions?.push === true && !row.archived,
      original: row.fork === false,
      forkCount: row.forks_count,
      defaultBranch: row.default_branch || null,
    }
  },

  async branchCommit(client, repo, branch) {
    // Not `/branches/`, which follows a branch that was renamed to its new name.
    const response = await client.request(`${client.apiUrl}${repoPath(repo)}/git/ref/heads/${branch.split('/').map(encodeURIComponent).join('/')}`)
    if (response.status === 404) return null
    if (response.status !== 200) throw client.failure(response)
    const { ref, object } = parsed(client, z.object({ ref: z.string(), object: z.object({ type: z.string(), sha: z.string() }) }), response.data)
    if (ref !== `refs/heads/${branch}` || object.type !== 'commit') throw client.unexpected()
    return object.sha
  },

  async isProtected(client, repo, branch) {
    const { data } = await client.api(`${repoPath(repo)}/branches/${encodeURIComponent(branch)}`)
    const row = parsed(client, z.object({ name: z.string(), protected: z.boolean() }), data)
    // One that was renamed is answered for under its new name.
    if (row.name !== branch) throw client.unexpected()
    return row.protected
  },

  pullsFrom: (client, repo, branch) => readPulls(client, repo, PULLS_FROM, branch),
  pullsInto: (client, repo, branch) => readPulls(client, repo, PULLS_INTO, branch),

  async openDraft(actor, repo, { title, description, source, target }) {
    const response = await actor.request(`${actor.apiUrl}${repoPath(repo)}/pulls`, {
      method: 'POST',
      json: { title, body: description, head: source, base: target, draft: true },
    })
    if (response.status === 422) throw new ProviderError('unavailable', whyNoDraft(response.data), 422)
    if (response.status !== 201) throw actor.failure(response)
    return parsed(actor, z.object({ number: z.number() }), response.data).number
  },

  async edit(actor, repo, number, { title, description, target }) {
    await actor.api(`${repoPath(repo)}/pulls/${number}`, { method: 'PATCH', json: { title, body: description, base: target } })
  },

  gitUrl: (client, name) => `${client.baseUrl}/${name}.git`,
  pullUrl: (client, name, number) => `${client.baseUrl}/${name}/pull/${number}`,

  kindOf(client, repo, address, { method = 'GET', json, form, query, authorization, headers }) {
    const root = `${client.apiUrl}${repoPath(repo)}`
    const pulls = `${root}/pulls`
    // A header can turn a request into another one, as `X-HTTP-Method-Override` does.
    if (form || query || headers || authorization !== undefined) return null
    if (method === 'GET') {
      if (json !== undefined) return null
      const refs = `${root}/git/ref/heads/`
      const branches = `${root}/branches/`
      // Unchanged by parsing, so there is no `..` in it, however it is written.
      const isPlain = !/[?#]/.test(address) && URL.parse(address)?.href === address
      const isRef = isPlain && address.startsWith(refs)
      // Nothing below a branch, such as the details of its protection.
      const isBranch = isPlain && address.startsWith(branches) && /^[^/]+$/.test(address.slice(branches.length))
      return address === root || isRef || isBranch ? 'read' : null
    }
    if (typeof json !== 'object' || json === null) return null
    const has = (...names: string[]) => Object.keys(json).every((name) => names.includes(name))
    if (method === 'POST' && address === graphqlAddress(client)) {
      // GraphQL changes things with a POST to the same address, so only these exact questions are let through.
      const asked = json as { query?: unknown; variables?: Record<string, unknown> }
      const { owner, name } = ownerAndName(repo)
      const isOurs = has('query', 'variables') && (asked.query === PULLS_FROM || asked.query === PULLS_INTO)
      return isOurs && asked.variables?.owner === owner && asked.variables.name === name ? 'read' : null
    }
    if (method === 'POST') {
      return address === pulls && has('title', 'body', 'head', 'base', 'draft') && (json as { draft?: unknown }).draft === true ? 'write' : null
    }
    // Nothing about its state, which closes it or opens it again.
    const isEdit = method === 'PATCH' && address.startsWith(`${pulls}/`) && /^\d+$/.test(address.slice(pulls.length + 1)) && has('title', 'body', 'base')
    return isEdit ? 'write' : null
  },
}
