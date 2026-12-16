import assert from 'node:assert/strict'
import { createHash, randomBytes } from 'node:crypto'
import { after, describe, test } from 'node:test'
import { type Client, closeDatabase, createClient, createTeam, signUpInvited, signUpOwner } from './helpers.ts'

after(closeDatabase)

const REDIRECT = 'http://localhost:33418/callback'

/** Posts a form the way an app would: no cookie, no Origin header. */
async function postForm(path: string, fields: Record<string, string>) {
  const { app } = await import('../app.ts')
  const response = await app.request(`/api${path}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams(fields).toString(),
  })
  const text = await response.text()
  return { status: response.status, body: text ? JSON.parse(text) : null, location: null }
}

async function register(redirectUris = [REDIRECT], name = 'Test App') {
  const response = await createClient().post('/oauth/register', { redirect_uris: redirectUris, client_name: name })
  return response
}

function pkce() {
  const verifier = randomBytes(32).toString('base64url')
  return { verifier, challenge: createHash('sha256').update(verifier).digest('base64url') }
}

/** Runs the whole sign-in as `user` and returns the tokens the app ends up with. */
async function connect(user: Client, workspaceId: string, redirectUri = REDIRECT) {
  const clientId = (await register()).body.client_id as string
  const { verifier, challenge } = pkce()
  const approved = await user.post('/oauth/authorize', {
    clientId,
    redirectUri,
    responseType: 'code',
    codeChallenge: challenge,
    codeChallengeMethod: 'S256',
    workspaceId,
    state: 'xyz',
  })
  assert.equal(approved.status, 200)
  const back = new URL(approved.body.redirectTo)
  assert.equal(back.searchParams.get('state'), 'xyz')
  const code = back.searchParams.get('code')!
  const exchange = { grant_type: 'authorization_code', code, code_verifier: verifier, client_id: clientId, redirect_uri: redirectUri }
  const tokens = await postForm('/oauth/token', exchange)
  return { clientId, code, exchange, back, tokens }
}

const mcp = (token: string | null, method = 'tools/list', params?: unknown) =>
  createClient().request(
    'POST',
    '/mcp',
    { jsonrpc: '2.0', id: 1, method, params },
    { Accept: 'application/json, text/event-stream', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
  )

describe('OAuth sign-in for apps', () => {
  test('the MCP endpoint tells apps where to sign in, and the metadata describes how', async () => {
    const { app } = await import('../app.ts')
    const refused = await app.request('http://sprout.test/api/mcp', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: '{}',
    })
    assert.equal(refused.status, 401)
    assert.equal(
      refused.headers.get('www-authenticate'),
      'Bearer resource_metadata="http://sprout.test/.well-known/oauth-protected-resource/api/mcp"',
    )

    const resource: any = await (await app.request('http://sprout.test/.well-known/oauth-protected-resource/api/mcp')).json()
    assert.equal(resource.resource, 'http://sprout.test/api/mcp')
    assert.deepEqual(resource.authorization_servers, ['http://sprout.test'])

    const server: any = await (await app.request('http://sprout.test/.well-known/oauth-authorization-server')).json()
    assert.equal(server.issuer, 'http://sprout.test')
    assert.equal(server.authorization_endpoint, 'http://sprout.test/oauth/authorize')
    assert.equal(server.token_endpoint, 'http://sprout.test/api/oauth/token')
    assert.deepEqual(server.code_challenge_methods_supported, ['S256'])
  })

  test('an app registers, the user approves, and the app can then use MCP as them', async () => {
    const { client: user, session } = await signUpOwner('Olive', 'Acme')
    await createTeam(user)
    const { tokens, back } = await connect(user, session.workspace.id)

    assert.equal(back.origin + back.pathname, REDIRECT)
    assert.equal(tokens.status, 200)
    assert.equal(tokens.body.token_type, 'Bearer')
    assert.ok(tokens.body.expires_in > 0)

    const called = await mcp(tokens.body.access_token, 'tools/call', { name: 'get_workspace', arguments: {} })
    assert.equal(called.status, 200)
    const workspace = JSON.parse(called.body.result.content[0].text)
    assert.equal(workspace.workspace, 'Acme')
    assert.equal(workspace.you.name, 'Olive')
  })

  test('a code works once, and only with the secret the app started with', async () => {
    const { client: user, session } = await signUpOwner()
    const first = await connect(user, session.workspace.id)
    assert.equal(first.tokens.status, 200)
    const again = await postForm('/oauth/token', first.exchange)
    assert.equal(again.status, 400)
    assert.equal(again.body.error, 'invalid_grant')

    // A second sign-in, where whoever intercepts the code does not know the verifier.
    const clientId = (await register()).body.client_id
    const approved = await user.post('/oauth/authorize', {
      clientId,
      redirectUri: REDIRECT,
      responseType: 'code',
      codeChallenge: pkce().challenge,
      codeChallengeMethod: 'S256',
      workspaceId: session.workspace.id,
    })
    const code = new URL(approved.body.redirectTo).searchParams.get('code')!
    const stolen = await postForm('/oauth/token', {
      grant_type: 'authorization_code',
      code,
      code_verifier: pkce().verifier,
      client_id: clientId,
      redirect_uri: REDIRECT,
    })
    assert.equal(stolen.body.error, 'invalid_grant')
  })

  test('refreshing replaces both tokens, and the old ones stop working', async () => {
    const { client: user, session } = await signUpOwner()
    const { tokens, clientId } = await connect(user, session.workspace.id)
    const refresh = { grant_type: 'refresh_token', refresh_token: tokens.body.refresh_token, client_id: clientId }

    const renewed = await postForm('/oauth/token', refresh)
    assert.equal(renewed.status, 200)
    assert.notEqual(renewed.body.access_token, tokens.body.access_token)
    assert.equal((await mcp(renewed.body.access_token)).status, 200)

    const old = await mcp(tokens.body.access_token)
    assert.equal(old.status, 401)
    assert.equal((await postForm('/oauth/token', refresh)).body.error, 'invalid_grant')
  })

  test('approval is refused for unknown apps, unregistered redirects and missing PKCE', async () => {
    const { client: user, session } = await signUpOwner()
    const clientId = (await register()).body.client_id
    const request = {
      clientId,
      redirectUri: REDIRECT,
      responseType: 'code',
      codeChallenge: pkce().challenge,
      codeChallengeMethod: 'S256',
    }
    const approve = (changes: object) => user.post('/oauth/authorize', { ...request, workspaceId: session.workspace.id, ...changes })

    assert.equal((await user.post('/oauth/authorize/check', request)).body.client.name, 'Test App')
    assert.equal((await approve({ clientId: crypto.randomUUID() })).status, 400)
    assert.equal((await approve({ redirectUri: 'https://evil.example/callback' })).status, 400)
    assert.equal((await approve({ codeChallengeMethod: 'plain' })).status, 400)
    assert.equal((await approve({ workspaceId: crypto.randomUUID() })).status, 404)
    // Apps listening on this computer may come back on a different port.
    assert.equal((await approve({ redirectUri: 'http://localhost:50123/callback' })).status, 200)
    // Nobody is signed in: the web app sends them to sign in first.
    assert.equal((await createClient().post('/oauth/authorize', request)).status, 401)
  })

  test('apps cannot register dangerous redirect addresses', async () => {
    assert.equal((await register(['https://app.example/cb', 'cursor://sprout/callback'])).status, 201)
    assert.equal((await register(['http://app.example/cb'])).body.error, 'invalid_redirect_uri')
    assert.equal((await register(['javascript:alert(1)'])).body.error, 'invalid_redirect_uri')
    assert.equal((await register([])).body.error, 'invalid_client_metadata')
  })

  test('a connected app cannot approve other apps or manage the account', async () => {
    const { client: user, session } = await signUpOwner()
    const { tokens, clientId } = await connect(user, session.workspace.id)
    const bearer = { Authorization: `Bearer ${tokens.body.access_token}` }
    const anonymous = createClient()

    const approval = await anonymous.request(
      'POST',
      '/oauth/authorize',
      {
        clientId,
        redirectUri: REDIRECT,
        responseType: 'code',
        codeChallenge: pkce().challenge,
        codeChallengeMethod: 'S256',
        workspaceId: session.workspace.id,
      },
      bearer,
    )
    assert.equal(approval.status, 403)
    assert.equal((await anonymous.request('GET', '/oauth/grants', undefined, bearer)).status, 403)
    assert.equal((await anonymous.request('PATCH', '/account', { name: 'X' }, bearer)).status, 403)
  })

  test('you can see and disconnect your connected apps; removal from a workspace disconnects them too', async () => {
    const { client: owner, session } = await signUpOwner('Owner', 'Acme')
    const { client: member, session: memberSession } = await signUpInvited(owner)
    const mine = await connect(owner, session.workspace.id)
    const theirs = await connect(member, session.workspace.id)

    const listed = await owner.get('/oauth/grants')
    assert.equal(listed.body.length, 1)
    assert.equal(listed.body[0].app, 'Test App')
    assert.equal(listed.body[0].workspace, 'Acme')

    const theirGrant = (await member.get('/oauth/grants')).body[0].id
    assert.equal((await owner.delete(`/oauth/grants/${theirGrant}`)).status, 404)

    assert.equal((await owner.delete(`/oauth/grants/${listed.body[0].id}`)).status, 204)
    assert.equal((await mcp(mine.tokens.body.access_token)).status, 401)

    assert.equal((await mcp(theirs.tokens.body.access_token)).status, 200)
    await owner.delete(`/members/${memberSession.user.id}`)
    assert.equal((await mcp(theirs.tokens.body.access_token)).status, 401)
  })

  test('an app can disconnect itself', async () => {
    const { client: user, session } = await signUpOwner()
    const { tokens } = await connect(user, session.workspace.id)
    assert.equal((await postForm('/oauth/revoke', { token: tokens.body.refresh_token })).status, 200)
    assert.equal((await mcp(tokens.body.access_token)).status, 401)
    assert.deepEqual((await user.get('/oauth/grants')).body, [])
  })
})
