/**
 * Test support: as much of GitHub as publishing needs, with one repository's branches and pull requests.
 * Whatever is asked of it is kept, so that a test can also show what was never sent.
 */
import { randomBytes } from 'node:crypto'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'

export interface HostPull {
  number: number
  state: 'OPEN' | 'MERGED' | 'CLOSED'
  draft: boolean
  autoMerge: boolean
  queued: boolean
  title: string
  body: string
  head: string
  /** Another number is a fork. */
  headRepo: number
  base: string
  author: number
}

export const personToken = 'ghu_the-whole-account'
export const client = { id: 'Iv1.sprout', secret: 'client-secret' }

const newState = () => ({
  repo: { id: 1, full_name: 'acme/website', private: false, visibility: 'public' as string | undefined, archived: false, push: true, fork: false as boolean | undefined, forks_count: 0 as number | undefined, default_branch: 'main' as string | null | undefined },
  branches: new Map<string, string>([['main', 'a'.repeat(40)]]),
  protectedBranches: [] as string[],
  /** Another public repository: acme/api, the one with number 2. */
  api: { branches: new Map<string, string>([['main', 'a'.repeat(40)]]), pulls: [] as HostPull[] },
  pulls: [] as HostPull[],
  /** Changes the answer to a request for a narrower token. */
  scoped: {} as { status?: number; permissions?: Record<string, string>; selection?: string; token?: string },
  narrowTokens: new Set<string>(),
  cancelled: [] as string[],
  cancelFails: false,
  requests: [] as { method: string; path: string; body: any }[],
  /** Runs before each request is answered, which waits for it. */
  before: null as ((method: string, path: string, body: any) => void | Promise<void>) | null,
  /** Opens a pull request, and then ends the connection without a word. */
  loseOpening: false,
  noDrafts: false,
  /** What the app may do where it is installed. */
  granted: { metadata: 'read', contents: 'write', pull_requests: 'write' } as Record<string, string>,
  /** Refuses to open one, in GitHub's words. */
  openingFails: null as { status: number; body: unknown } | null,
  /** Answers these requests with an error that repeats them. */
  fails: null as ((method: string, path: string) => boolean) | null,
})

export async function startPublishingHost() {
  const state = newState()
  let baseUrl = ''
  const server = createServer(async (request, response) => {
    let text = ''
    for await (const chunk of request) text += chunk
    const url = new URL(request.url!, baseUrl)
    const path = decodeURIComponent(url.pathname)
    const body = text ? JSON.parse(text) : null
    const method = request.method!
    state.requests.push({ method, path, body })
    await state.before?.(method, path, body)
    const json = (value: unknown, status = 200) => response.writeHead(status, { 'Content-Type': 'application/json' }).end(JSON.stringify(value))
    // Real servers repeat parts of the request.
    const refuse = (status: number) => json({ message: `refused ${text} ${request.headers.authorization}` }, status)

    if (state.fails?.(method, path)) return refuse(500)
    const app = `/api/v3/applications/${client.id}/token`
    if (path.startsWith(app)) {
      if (request.headers.authorization !== `Basic ${Buffer.from(`${client.id}:${client.secret}`).toString('base64')}`) return refuse(401)
      if (method === 'DELETE') {
        if (state.cancelFails) return refuse(500)
        state.cancelled.push(body.access_token)
        state.narrowTokens.delete(body.access_token)
        return response.writeHead(204).end()
      }
      if (path !== `${app}/scoped` || body.access_token !== personToken || body.target !== 'acme') return refuse(404)
      const { scoped } = state
      if (scoped.status) return refuse(scoped.status)
      const token = scoped.token ?? `ghu_narrow-${randomBytes(6).toString('hex')}`
      state.narrowTokens.add(token)
      const permissions = scoped.permissions ?? { metadata: 'read', ...body.permissions }
      return json({ token, expires_at: null, installation: { permissions, repository_selection: scoped.selection ?? 'selected' } })
    }

    // Asked by the app itself.
    if (path === '/api/v3/app') return json({ permissions: state.granted, events: [] })
    if (/^\/api\/v3\/repos\/acme\/(website|api)\/installation$/.test(path)) return json({ id: 5, account: { id: 9, login: 'acme' }, permissions: state.granted })

    const token = request.headers.authorization?.replace('Bearer ', '') ?? ''
    // Also for the token of a push. It is for git only.
    if (token !== personToken) return refuse(401)

    const isApi = path.startsWith('/api/v3/repos/acme/api') || body?.variables?.name === 'api'
    const repo = isApi ? { ...state.repo, id: 2, full_name: 'acme/api' } : state.repo
    const { branches, pulls } = isApi ? state.api : state
    const find = (number: number) => pulls.find((pull) => pull.number === number)
    if (path === '/api/graphql') {
      const wanted = pulls.filter((pull) =>
        body.query.includes('headRefName: $branch') ? pull.head === body.variables.branch : pull.base === body.variables.branch && pull.state === 'OPEN',
      )
      return json({
        data: {
          repository: {
            databaseId: repo.id,
            pullRequests: {
              pageInfo: { hasNextPage: wanted.length > 100 },
              nodes: wanted.sort((a, b) => b.number - a.number).slice(0, 100).map((pull) => ({
                ...{ number: pull.number, state: pull.state, isDraft: pull.draft, isInMergeQueue: pull.queued, title: pull.title, body: pull.body },
                ...{ autoMergeRequest: pull.autoMerge ? { enabledAt: 'now' } : null, headRefName: pull.head, baseRefName: pull.base },
                ...{ headRepository: { databaseId: pull.headRepo }, author: { databaseId: pull.author } },
              })),
            },
          },
        },
      })
    }
    const root = `/api/v3/repos/${repo.full_name}`
    if (path === root) {
      const { push, ...rest } = repo
      return json({ ...rest, permissions: { push } })
    }
    if (path.startsWith(`${root}/git/ref/heads/`)) {
      const name = path.slice(`${root}/git/ref/heads/`.length)
      const sha = branches.get(name)
      return sha ? json({ ref: `refs/heads/${name}`, object: { type: 'commit', sha } }) : refuse(404)
    }
    if (method === 'GET' && path.startsWith(`${root}/branches/`)) {
      const name = path.slice(`${root}/branches/`.length)
      return branches.has(name) ? json({ name, protected: state.protectedBranches.includes(name) }) : refuse(404)
    }
    if (method === 'POST' && path === `${root}/pulls`) {
      if (state.openingFails) return json(state.openingFails.body, state.openingFails.status)
      if (!branches.has(body.head) || !branches.has(body.base) || (body.draft && state.noDrafts)) return refuse(422)
      if (pulls.some((pull) => pull.head === body.head && pull.state === 'OPEN')) return refuse(422)
      const number = pulls.length + 1
      pulls.push(hostPull({ number, headRepo: repo.id, title: body.title, body: body.body.replaceAll('\n', '\r\n'), head: body.head, base: body.base, draft: body.draft }))
      if (state.loseOpening) return request.socket.destroy()
      return json({ number }, 201)
    }
    const pull = find(Number(path.slice(`${root}/pulls/`.length)))
    if (method === 'PATCH' && pull) {
      Object.assign(pull, Object.fromEntries(Object.entries(body).filter(([name]) => ['title', 'body', 'base'].includes(name))))
      return json({ number: pull.number })
    }
    return refuse(404)
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  return {
    baseUrl,
    state,
    reset: () => Object.assign(state, newState()),
    /** Everything that would change something, but for tokens. */
    writes: () => state.requests.filter(({ method, path }) => method !== 'GET' && !path.includes('/applications/') && path !== '/api/graphql'),
    stop: () => {
      server.closeAllConnections()
      server.close()
    },
  }
}

export const hostPull = (given: Partial<HostPull> & Pick<HostPull, 'number' | 'head'>): HostPull => ({
  state: 'OPEN', draft: true, autoMerge: false, queued: false, title: 'A title', body: '', headRepo: 1, base: 'main', author: 11, ...given,
})