/**
 * Test support: a stand-in GitHub, GitLab or Forgejo on this computer. It answers the parts of
 * their APIs Sprout uses, following their documentation, and keeps its state in plain objects
 * that a test can change to act out what happens on the real thing.
 */
import { createHash, createPublicKey, generateKeyPairSync, randomBytes } from 'node:crypto'
import { type Server, createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { jwtVerify } from 'jose'
import { answerPulls, newPullState } from './pull-request-host.ts'

export type Kind = 'github' | 'gitlab' | 'forgejo'

interface Person {
  id: number
  login: string
}
interface Token {
  person: Person | null
  scopes: string[]
  /** For an installed app's token: the repositories it is limited to. */
  repositoryIds?: number[]
  expires?: string
  /** What an installed app's token may do. Others may do whatever their person can. */
  permissions?: Record<string, string>
  /** A person's token that was not given any permission to change things. */
  readOnly?: boolean
}
interface Repo {
  id: number
  name: string
  private: boolean
  /** Logins of those who can see it. */
  readers: string[]
  /** Logins of those who can change it, if not all of them. */
  writers?: string[]
}
interface Installation {
  id: number
  account: Person
  suspended: boolean
  repositoryIds: number[]
  /** Logins of those GitHub lists the installation for. */
  members: string[]
  /** What the account has approved. */
  permissions?: Record<string, string>
}
/** What an app made by an earlier version of Sprout has. */
const READ_ONLY = { metadata: 'read', contents: 'read', pull_requests: 'read', checks: 'read', statuses: 'read' }

const random = () => randomBytes(12).toString('hex')

export async function startCodeHost(kind: Kind, port = 0) {
  const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 })
  const state = {
    tokens: new Map<string, Token>(),
    refreshTokens: new Map<string, Person>(),
    /** Codes waiting to be swapped, with the PKCE challenge each must be answered with. */
    codes: new Map<string, { person: Person; challenge: string | null; redirectUri: string | null }>(),
    repos: [] as Repo[],
    installations: [] as Installation[],
    /** Pull requests, and what has been asked to change them. */
    ...newPullState(),
    /** What the app itself asks for, and which events it gets. */
    appPermissions: READ_ONLY as Record<string, string>,
    appEvents: [] as string[],
    /** Who signs in when a browser opens the sign-in page. */
    visitor: null as Person | null,
    client: { id: 'sprout-client', secret: 'sprout-client-secret' },
    app: { id: 4242, slug: 'sprout-test', webhookSecret: 'sprout-webhook-secret', pem: privateKey.export({ type: 'pkcs1', format: 'pem' }).toString() },
    accessSeconds: 7200,
    /** Every API call fails with this status while it is set. */
    outage: null as number | null,
    /** The status to refuse a path with, for a token that may read some things and not others. */
    refusal: null as ((path: string) => number | null) | null,
    /** Slows token requests down, so that several overlap. */
    tokenDelayMs: 0,
    /** Runs after a request arrives and before it is answered, to act out what happens meanwhile. */
    beforeAnswer: null as ((path: string) => Promise<void>) | null,
    refreshes: 0,
    revoked: [] as string[],
    requests: [] as { method: string; path: string; authorization: string | null }[],
  }
  let baseUrl = ''
  const prefix = { github: '/api/v3', gitlab: '/api/v4', forgejo: '/api/v1' }[kind]

  function issue(person: Person, scopes: string[] = []) {
    const accessToken = `access-${random()}`
    const refreshToken = `refresh-${random()}`
    state.tokens.set(accessToken, { person, scopes })
    state.refreshTokens.set(refreshToken, person)
    return { access_token: accessToken, refresh_token: refreshToken, expires_in: state.accessSeconds, token_type: 'bearer', scope: scopes.join(' ') }
  }

  const repoBody = (repo: Repo) =>
    kind === 'gitlab'
      ? { id: repo.id, path_with_namespace: repo.name, web_url: `${baseUrl}/${repo.name}`, visibility: repo.private ? 'private' : 'public', default_branch: 'main' }
      : { id: repo.id, full_name: repo.name, html_url: `${baseUrl}/${repo.name}`, private: repo.private, default_branch: 'main' }

  const server: Server = createServer(async (request, response) => {
    const url = new URL(request.url!, baseUrl)
    const path = url.pathname
    let body = ''
    for await (const chunk of request) body += chunk
    const authorization = request.headers.authorization ?? null
    state.requests.push({ method: request.method!, path, authorization })
    await state.beforeAnswer?.(path)
    const json = (value: unknown, status = 200, headers: Record<string, string> = {}) => {
      response.writeHead(status, { 'Content-Type': 'application/json', ...headers })
      response.end(JSON.stringify(value))
    }
    // Real servers repeat the request in some errors; Sprout must never pass this on.
    const refuse = (status: number) => json({ message: `refused ${authorization} ${body}` }, status)
    const page = <T>(items: T[], sizeName = 'per_page') => {
      const size = Number(url.searchParams.get(sizeName) ?? 30)
      const start = (Number(url.searchParams.get('page') ?? 1) - 1) * size
      return items.slice(start, start + size)
    }

    // --- Pages a browser visits ------------------------------------------------
    if (request.method === 'GET' && ['/login/oauth/authorize', '/oauth/authorize'].includes(path)) {
      const redirectUri = url.searchParams.get('redirect_uri')!
      const code = `code-${random()}`
      if (!state.visitor) return json({ error: 'nobody is signed in' }, 403)
      state.codes.set(code, { person: state.visitor, challenge: url.searchParams.get('code_challenge'), redirectUri })
      response.writeHead(302, { Location: `${redirectUri}?code=${code}&state=${url.searchParams.get('state')}` })
      return response.end()
    }
    if (kind === 'github' && request.method === 'POST' && path.endsWith('/settings/apps/new')) {
      const manifest = JSON.parse(new URLSearchParams(body).get('manifest')!)
      response.writeHead(302, { Location: `${manifest.redirect_url}?code=manifest-code&state=${url.searchParams.get('state')}` })
      return response.end()
    }

    // --- Tokens ------------------------------------------------------------------
    if (request.method === 'POST' && ['/login/oauth/access_token', '/oauth/token'].includes(path)) {
      if (state.tokenDelayMs) await new Promise((resolve) => setTimeout(resolve, state.tokenDelayMs))
      if (state.outage) return refuse(state.outage)
      const form = new URLSearchParams(body)
      // GitHub reports errors with a 200.
      const error = (code: string) => json({ error: code, error_description: `about ${body}` }, kind === 'github' ? 200 : 400)
      if (form.get('client_id') !== state.client.id || form.get('client_secret') !== state.client.secret) {
        return error(kind === 'github' ? 'incorrect_client_credentials' : 'invalid_client')
      }
      if (form.get('grant_type') === 'authorization_code') {
        const code = state.codes.get(form.get('code') ?? '')
        state.codes.delete(form.get('code') ?? '')
        const answer = createHash('sha256').update(form.get('code_verifier') ?? '').digest('base64url')
        if (!code || code.challenge !== answer || code.redirectUri !== form.get('redirect_uri')) {
          return error(kind === 'github' ? 'bad_verification_code' : 'invalid_grant')
        }
        return json(issue(code.person, kind === 'gitlab' ? ['read_api'] : []))
      }
      state.refreshes += 1
      const person = state.refreshTokens.get(form.get('refresh_token') ?? '')
      if (!person || (kind === 'gitlab' && !form.get('redirect_uri'))) {
        return error({ github: 'bad_refresh_token', gitlab: 'invalid_grant', forgejo: 'unauthorized_client' }[kind])
      }
      // A refresh token works once, and using it ends the access token it came with.
      state.refreshTokens.delete(form.get('refresh_token')!)
      for (const [token, owner] of state.tokens) if (owner.person === person && token.startsWith('access-')) state.tokens.delete(token)
      return json(issue(person, kind === 'gitlab' ? ['read_api'] : []))
    }
    if (kind === 'gitlab' && path === '/oauth/revoke') {
      state.revoked.push(new URLSearchParams(body).get('token')!)
      return json({})
    }

    const isGraphQL = kind === 'github' && path === '/api/graphql'
    if (!path.startsWith(prefix) && !isGraphQL) return json({ error: 'not_found' }, 404)
    if (state.outage) return refuse(state.outage)
    const refusal = state.refusal?.(path)
    if (refusal) return refuse(refusal)
    const route = isGraphQL ? '/graphql' : path.slice(prefix.length)

    // --- GitHub: as the app --------------------------------------------------------
    if (kind === 'github') {
      if (route === '/meta') return json({ installed_version: '3.23.0' })
      if (route === '/app-manifests/manifest-code/conversions' && request.method === 'POST') {
        return json(
          {
            id: state.app.id,
            slug: state.app.slug,
            client_id: state.client.id,
            client_secret: state.client.secret,
            pem: state.app.pem,
            webhook_secret: state.app.webhookSecret,
            html_url: `${baseUrl}/github-apps/${state.app.slug}`,
          },
          201,
        )
      }
      if (route === `/applications/${state.client.id}/token` && request.method === 'DELETE') {
        const expected = `Basic ${Buffer.from(`${state.client.id}:${state.client.secret}`).toString('base64')}`
        if (authorization !== expected) return refuse(401)
        const token = JSON.parse(body).access_token
        state.revoked.push(token)
        state.tokens.delete(token)
        response.writeHead(204)
        return response.end()
      }
      if (route === `/applications/${state.client.id}/token/scoped` && request.method === 'POST') {
        const { access_token: whole, permissions } = JSON.parse(body)
        if (!state.tokens.has(whole)) return refuse(404)
        return json({ token: `narrow-${random()}`, expires_at: null, installation: { permissions, repository_selection: 'selected' } })
      }
      const [, installedOn] = /^\/repos\/(.+)\/installation$/.exec(route) ?? []
      if (route === '/app' || route.startsWith('/app/') || installedOn) {
        try {
          const { payload } = await jwtVerify(authorization?.replace('Bearer ', '') ?? '', createPublicKey(publicKey.export({ type: 'spki', format: 'pem' })))
          if (payload.iss !== String(state.app.id) || payload.exp! - payload.iat! > 600) return refuse(401)
        } catch {
          return refuse(401)
        }
        if (route === '/app') return json({ id: state.app.id, slug: state.app.slug, permissions: state.appPermissions, events: state.appEvents })
        if (installedOn) {
          const repo = state.repos.find(({ name }) => name === decodeURIComponent(installedOn))
          const found = state.installations.find((row) => repo && row.repositoryIds.includes(repo.id))
          return found ? json({ id: found.id, account: found.account, permissions: found.permissions ?? READ_ONLY }) : refuse(404)
        }
        const [, id, , action] = /^\/app\/installations\/(\d+)(\/(access_tokens))?$/.exec(route) ?? []
        const installation = state.installations.find((row) => row.id === Number(id))
        if (!installation) return refuse(404)
        if (!action) return json({ id: installation.id, account: installation.account, suspended_at: installation.suspended ? '2026-12-01T00:00:00Z' : null, permissions: installation.permissions ?? READ_ONLY })
        if (installation.suspended) return refuse(403)
        const { repository_ids: wanted, permissions = installation.permissions ?? READ_ONLY } = JSON.parse(body) as { repository_ids: number[]; permissions?: Record<string, string> }
        if (!wanted.every((repo) => installation.repositoryIds.includes(repo))) return refuse(422)
        // Nothing the account has not approved can be asked for.
        const approved = installation.permissions ?? READ_ONLY
        if (Object.entries(permissions).some(([name, level]) => !approved[name as keyof typeof approved] || (level === 'write' && approved[name as keyof typeof approved] !== 'write'))) return refuse(422)
        const token = `installation-${random()}`
        state.tokens.set(token, { person: null, scopes: [], repositoryIds: wanted, permissions })
        return json({ token, expires_at: new Date(Date.now() + 3600_000).toISOString() }, 201)
      }
    }

    // --- As whoever the token belongs to -------------------------------------------------
    if (kind === 'forgejo' && route === '/version') return json({ version: state.version })
    const token = state.tokens.get(authorization?.replace('Bearer ', '') ?? '')
    if (!token) return refuse(401)
    const { person, scopes } = token
    const visible = state.repos.filter((repo) => person && repo.readers.includes(person.login))
    const people = [...new Map([...state.tokens.values()].flatMap((one) => (one.person ? [[one.person.id, one.person] as const] : []))).values()]
    const answered = answerPulls(state, {
      kind, baseUrl, route, url, body, person, people, json, refuse,
      method: request.method!,
      headers: request.headers,
      repos: token.repositoryIds ? state.repos.filter((repo) => token.repositoryIds!.includes(repo.id)) : visible,
      readOnly: person === null || token.readOnly === true || (kind === 'gitlab' && !scopes.includes('api')) || (kind === 'forgejo' && scopes.length > 0 && !scopes.includes('write:repository')),
      text: (value) => response.writeHead(200, { 'Content-Type': 'text/plain' }).end(value),
      empty: (status = 204) => response.writeHead(status).end(),
      drop: () => request.socket.destroy(),
    })
    if (answered) return

    if (kind === 'github') {
      const extra: Record<string, string> = token.expires ? { 'github-authentication-token-expiration': token.expires } : {}
      if (route === '/user' && person) return json(person, 200, extra)
      if (route === '/user/repos') return json(page(visible).map(repoBody))
      if (route === '/installation/repositories' && token.repositoryIds) {
        return json({ repositories: page(state.repos.filter((repo) => token.repositoryIds!.includes(repo.id))).map(repoBody) })
      }
      const reachable = state.installations.filter((row) => person && row.members.includes(person.login))
      if (route === '/user/installations') {
        return json({
          installations: page(reachable).map((row) => ({ id: row.id, account: row.account, suspended_at: row.suspended ? '2026-12-01T00:00:00Z' : null, permissions: row.permissions ?? READ_ONLY })),
        })
      }
      const [, id] = /^\/user\/installations\/(\d+)\/repositories$/.exec(route) ?? []
      const installation = reachable.find((row) => row.id === Number(id))
      if (installation) return json({ repositories: page(visible.filter((repo) => installation.repositoryIds.includes(repo.id))).map(repoBody) })
    }

    if (kind === 'gitlab' && person) {
      if (route === '/version') return json({ version: '18.7.0' })
      if (route === '/user') return json({ id: person.id, username: person.login })
      if (route === '/projects') return scopes.includes('read_api') || scopes.includes('api') ? json(page(visible).map(repoBody)) : refuse(403)
      if (route === '/personal_access_tokens/self') {
        return token.expires ? json({ scopes, expires_at: token.expires }) : refuse(401)
      }
    }

    if (kind === 'forgejo' && person) {
      // A token from signing in has no scopes, and can do everything.
      const may = (scope: string) => scopes.length === 0 || scopes.includes(scope) || scopes.includes(scope.replace('read:', 'write:'))
      if (route === '/user') return may('read:user') ? json(person) : refuse(403)
      if (route === '/user/repos') {
        if (!may('read:user') || !may('read:repository')) return refuse(403)
        // This server's administrator has made pages shorter than Sprout asks for.
        url.searchParams.set('limit', '2')
        return json(page(visible, 'limit').map(repoBody), 200, { 'X-Total-Count': String(visible.length) })
      }
      if (route === '/repos/search') {
        if (!may('read:repository')) return refuse(403)
        const found = state.repos.filter((repo) => (repo.private ? visible.includes(repo) : url.searchParams.get('is_private') !== 'true'))
        return json({ data: page(found, 'limit').map(repoBody) }, 200, { 'X-Total-Count': String(found.length) })
      }
    }
    return refuse(404)
  })
  await new Promise<void>((resolve) => server.listen(port, '127.0.0.1', resolve))
  baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`

  return {
    baseUrl,
    state,
    /** Creates an access token as if on the host's settings page. */
    createToken(person: Person, scopes: string[], expires?: string) {
      const token = `pasted-${random()}`
      state.tokens.set(token, { person, scopes, expires })
      return token
    },
    stop: () => {
      server.closeAllConnections()
      return new Promise((resolve) => server.close(resolve))
    },
  }
}

export type CodeHostStandIn = Awaited<ReturnType<typeof startCodeHost>>
