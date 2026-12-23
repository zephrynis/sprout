import assert from 'node:assert/strict'
import { createHmac, randomBytes } from 'node:crypto'
import { after, before, beforeEach, describe, test } from 'node:test'
import { eq } from 'drizzle-orm'
import { type CodeHostStandIn, startCodeHost } from './code-host.ts'
import { type Client, closeDatabase, createClient, signUpInvited, signUpOwner } from './helpers.ts'

// Loaded after the helpers, which choose the test database.
const { reencryptConnectionSecrets, useConnection } = await import('../connections/credentials.ts')
const { checkDueConnections } = await import('../connections/daily-check.ts')
const { findConnections } = await import('../connections/service.ts')
const { db } = await import('../db/client.ts')
const { connections, integrations } = await import('../db/schema.ts')

const newKey = () => randomBytes(32).toString('base64')
const KEY = newKey()

const ada = { id: 11, login: 'ada' }
const ben = { id: 12, login: 'ben' }
const acme = { id: 900, login: 'acme' }

let github: CodeHostStandIn
let gitlab: CodeHostStandIn
let forgejo: CodeHostStandIn
let admin: Client
/** Every response any test receives, to be searched for secrets at the end. */
const transcript: string[] = []

/** Remembers what a browser is sent. */
function watched(client: Client): Client {
  const watch =
    (method: 'get' | 'post' | 'patch' | 'delete') =>
    async (path: string, body?: unknown) => {
      const response = await client[method](path, body)
      transcript.push(JSON.stringify(response))
      return response
    }
  return { ...client, get: watch('get'), post: watch('post'), patch: watch('patch'), delete: watch('delete') } as Client
}

const ids: Record<'github' | 'gitlab' | 'forgejo', string> = { github: '', gitlab: '', forgejo: '' }

before(async () => {
  process.env.SPROUT_SECRET_KEY = KEY
  ;[github, gitlab, forgejo] = await Promise.all([startCodeHost('github'), startCodeHost('gitlab'), startCodeHost('forgejo')])
  for (const host of [github, gitlab, forgejo]) {
    host.state.repos.push(
      { id: 1, name: 'acme/website', private: false, readers: ['ada', 'ben'] },
      { id: 2, name: 'acme/api', private: true, readers: ['ada', 'ben'] },
      { id: 3, name: 'acme/payroll', private: true, readers: ['ben'] },
      { id: 4, name: 'ada/notes', private: true, readers: ['ada'] },
    )
  }
  admin = watched((await signUpOwner('Ada Admin', 'Acme')).client)
})
after(async () => {
  await Promise.all([github.stop(), gitlab.stop(), forgejo.stop()])
  await closeDatabase()
})
beforeEach(() => {
  process.env.SPROUT_SECRET_KEY = KEY
  delete process.env.SPROUT_SECRET_KEY_PREVIOUS
  for (const host of [github, gitlab, forgejo]) Object.assign(host.state, { outage: null, tokenDelayMs: 0, visitor: ada })
})

const row = async (id: string) => (await db.select().from(connections).where(eq(connections.id, id)))[0]
const listOf = async (client: Client, owner = 'personal') => (await client.get(`/connections?owner=${owner}`)).body
const asPath = (address: string) => new URL(address).pathname.replace(/^\/api/, '') + new URL(address).search

/** Follows a sign-in out to the stand-in and back, as a browser would. Returns where it lands. */
async function signIn(client: Client, body: object, returning = client) {
  const started = await client.post('/connections/authorize', body)
  assert.equal(started.status, 200, JSON.stringify(started.body))
  const visited = await fetch(started.body.redirectTo, { redirect: 'manual' })
  return (await returning.get(asPath(visited.headers.get('location')!))).location!
}
const idIn = (landed: string, name: string) => new URL(landed, 'http://sprout').searchParams.get(name)!

describe('integrations', () => {
  test('without an encryption key they are off, and say so', async () => {
    delete process.env.SPROUT_SECRET_KEY
    const listed = await admin.get('/admin/integrations')
    assert.deepEqual(listed.body.encryption, { enabled: false, previousKey: null })
    const refused = await admin.post('/admin/integrations', { provider: 'github', name: 'GitHub' })
    assert.equal(refused.body.error.code, 'encryption_key_missing')
    assert.deepEqual((await admin.get('/connections/integrations')).body, { enabled: false, integrations: [] })
  })

  test('an administrator adds a server and tests it; nobody else can', async () => {
    const { client: other } = await signUpOwner('Otto')
    assert.equal((await other.get('/admin/integrations')).status, 403)
    assert.equal((await other.post('/admin/integrations', { provider: 'github', name: 'GitHub' })).status, 403)
    assert.equal((await other.post('/admin/integrations/x/github-app', { public: false })).status, 403)

    const input = { provider: 'forgejo', name: 'Our Forgejo', baseUrl: `${forgejo.baseUrl}/` }
    // A private address needs the switch, whether it is noticed at once (plain http) or on connecting.
    assert.match((await admin.post('/admin/integrations', input)).body.error.message, /https/)
    const created = await admin.post('/admin/integrations', { ...input, allowPrivateNetwork: true })
    assert.equal(created.status, 201)
    assert.equal(created.body.baseUrl, forgejo.baseUrl)
    ids.forgejo = created.body.id
    assert.deepEqual((await admin.post(`/admin/integrations/${ids.forgejo}/test`)).body, {
      ok: true,
      message: `Reached ${new URL(forgejo.baseUrl).host}.`,
    })

    assert.equal((await admin.post('/admin/integrations', { ...input, allowPrivateNetwork: true })).body.error.code, 'already_added')
    const guarded = await admin.post('/admin/integrations', { provider: 'forgejo', name: 'Metadata', baseUrl: 'https://169.254.169.254' })
    assert.deepEqual((await admin.post(`/admin/integrations/${guarded.body.id}/test`)).body, { ok: false, message: 'That address is not allowed.' })
    assert.equal((await admin.delete(`/admin/integrations/${guarded.body.id}`)).status, 204)
    for (const baseUrl of ['not a url', 'file:///etc', 'https://user:pass@git.example.com', 'https://git.example.com?x=1']) {
      assert.equal((await admin.post('/admin/integrations', { provider: 'forgejo', name: 'Bad', baseUrl })).status, 400, baseUrl)
    }
    assert.equal((await admin.post('/admin/integrations', { provider: 'forgejo', name: 'No address' })).status, 400)
    assert.equal((await admin.post('/admin/integrations', { provider: 'gitea', name: 'Unknown' })).status, 400)
  })

  test('an address of something else is noticed', async () => {
    const wrong = await admin.post('/admin/integrations', {
      provider: 'gitlab', name: 'Wrong', baseUrl: forgejo.baseUrl, allowPrivateNetwork: true,
    })
    const tested = await admin.post(`/admin/integrations/${wrong.body.id}/test`)
    assert.equal(tested.body.ok, false)
    assert.match(tested.body.message, /No GitLab API/)
    await admin.delete(`/admin/integrations/${wrong.body.id}`)
  })

  test('client details are write-only, and must be complete', async () => {
    const input = { provider: 'gitlab', name: 'Our GitLab', baseUrl: gitlab.baseUrl, allowPrivateNetwork: true, clientId: 'sprout-client' }
    assert.equal((await admin.post('/admin/integrations', input)).status, 400)
    const created = await admin.post('/admin/integrations', { ...input, clientSecret: gitlab.state.client.secret })
    ids.gitlab = created.body.id
    assert.equal(created.body.clientId, 'sprout-client')
    assert.match(created.body.callbackUrl, new RegExp(`/api/connect/${ids.gitlab}/callback$`))
    const [stored] = await db.select().from(integrations).where(eq(integrations.id, ids.gitlab))
    assert.match(stored.secrets!, /^v1\./)

    // A different client ID needs its own secret.
    assert.equal((await admin.patch(`/admin/integrations/${ids.gitlab}`, { clientId: 'other' })).status, 400)
    assert.equal((await admin.patch(`/admin/integrations/${ids.gitlab}`, { name: 'GitLab' })).body.name, 'GitLab')

    const added = await admin.post('/admin/integrations', { provider: 'github', name: 'GitHub', baseUrl: github.baseUrl, allowPrivateNetwork: true })
    ids.github = added.body.id
    await admin.patch(`/admin/integrations/${ids.forgejo}`, { clientId: 'sprout-client', clientSecret: forgejo.state.client.secret })
  })

  test('without PUBLIC_URL in production, only tokens are offered', async () => {
    process.env.NODE_ENV = 'production'
    try {
      const { integrations: offered } = (await admin.get('/connections/integrations')).body
      assert.ok(offered.every((one: any) => one.methods.personal.join() === 'token'))
      assert.equal((await admin.get('/admin/integrations')).body.hasPublicAddress, false)
      process.env.PUBLIC_URL = 'https://sprout.example.com'
      const [first] = (await admin.get('/admin/integrations')).body.integrations
      assert.ok(first.callbackUrl.startsWith('https://sprout.example.com/api/connect/'))
    } finally {
      delete process.env.NODE_ENV
      delete process.env.PUBLIC_URL
    }
  })
})

describe('connecting with a token', () => {
  test('each host shows the account and its repositories', async () => {
    const tokens = {
      github: github.createToken(ada, [], '2027-03-18 19:49:22 UTC'),
      gitlab: gitlab.createToken(ada, ['read_api'], '2027-06-01'),
      forgejo: forgejo.createToken(ada, ['read:user', 'read:repository', 'read:issue']),
    }
    for (const host of ['github', 'gitlab', 'forgejo'] as const) {
      const created = await admin.post('/connections', { integrationId: ids[host], owner: 'personal', token: tokens[host] })
      assert.equal(created.status, 201, JSON.stringify(created.body))
      assert.equal(created.body.accountName, 'ada')
      assert.equal(created.body.status, 'active')
      const expected = { github: '2027-03-18T19:49:22.000Z', gitlab: '2027-06-01T00:00:00.000Z', forgejo: null }[host]
      assert.equal(created.body.expiresAt, expected)
      const listed = await admin.get(`/connections/${created.body.id}/repositories`)
      assert.deepEqual(listed.body.repositories.map((repo: any) => repo.name), ['acme/website', 'acme/api', 'ada/notes'])
      assert.equal(listed.body.truncated, false)
      assert.equal(listed.body.repositories[1].private, true)
      assert.ok((await row(created.body.id)).lastUsedAt)
    }
    assert.equal((await listOf(admin)).length, 3)
  })

  test('a token that is wrong or lacks permission is refused and not saved', async () => {
    const before = (await listOf(admin)).length
    const wrong = await admin.post('/connections', { integrationId: ids.github, owner: 'personal', token: 'nope' })
    assert.equal(wrong.body.error.code, 'token_refused')
    const weak = gitlab.createToken(ada, ['read_user'])
    const refused = await admin.post('/connections', { integrationId: ids.gitlab, owner: 'personal', token: weak })
    assert.match(refused.body.error.message, /permission may be missing/)
    const header = await admin.post('/connections', { integrationId: ids.github, owner: 'personal', token: 'a\r\nX-Evil: 1' })
    assert.equal(header.status, 400)
    assert.equal((await listOf(admin)).length, before)
  })

  test('a Forgejo token limited to some repositories works, without naming its account', async () => {
    const limited = forgejo.createToken(ada, ['read:repository', 'read:issue'])
    const created = await admin.post('/connections', { integrationId: ids.forgejo, owner: 'personal', token: limited, name: 'Two repositories' })
    assert.equal(created.status, 201)
    assert.equal(created.body.accountName, null)
    const listed = (await admin.get(`/connections/${created.body.id}/repositories`)).body
    assert.deepEqual(listed.repositories.map((repo: any) => repo.name), ['acme/api', 'ada/notes'])
    assert.match(listed.note, /only the private repositories/)
    await admin.delete(`/connections/${created.body.id}`)
  })

  test('a long list is read page by page, up to a limit', async () => {
    const many = Array.from({ length: 1100 }, (_, n) => ({ id: 1000 + n, name: `big/repo-${n}`, private: false, readers: ['cy'] }))
    gitlab.state.repos.push(...many)
    const token = gitlab.createToken({ id: 13, login: 'cy' }, ['read_api'])
    const { id } = (await admin.post('/connections', { integrationId: ids.gitlab, owner: 'personal', token })).body
    const listed = (await admin.get(`/connections/${id}/repositories`)).body
    assert.equal(listed.repositories.length, 1000)
    assert.equal(listed.truncated, true)
    await admin.delete(`/connections/${id}`)
  })

  test('nobody can reach another person\'s connection', async () => {
    const { client: other } = await signUpOwner('Nosy')
    const [mine] = await listOf(admin)
    for (const response of [
      await other.get(`/connections/${mine.id}/repositories`),
      await other.post(`/connections/${mine.id}/test`),
      await other.patch(`/connections/${mine.id}`, { name: 'Taken' }),
      await other.delete(`/connections/${mine.id}`),
    ]) {
      assert.equal(response.status, 404)
    }
    assert.deepEqual(await listOf(other), [])
    // Not even an administrator, who only sees how many there are.
    const seen = (await admin.get('/admin/integrations')).body.integrations.find((one: any) => one.id === mine.integration.id)
    assert.deepEqual(seen.connections, { personal: 1, workspace: 0 })
  })

  test('an API token cannot see or change connections', async () => {
    const { token } = (await admin.post('/tokens', { name: 'Script' })).body
    transcript.pop()
    const asScript = (method: string, path: string, body?: unknown) =>
      createClient().request(method, path, body, { Authorization: `Bearer ${token}` })
    const [mine] = await listOf(admin)
    assert.equal((await asScript('GET', '/connections?owner=personal')).status, 403)
    assert.equal((await asScript('GET', '/connections/integrations')).status, 403)
    assert.equal((await asScript('POST', '/connections', { integrationId: ids.github, owner: 'personal', token: 'x' })).status, 403)
    assert.equal((await asScript('POST', '/connections/authorize', { integrationId: ids.gitlab, owner: 'personal' })).status, 403)
    assert.equal((await asScript('DELETE', `/connections/${mine.id}`)).status, 403)
    assert.equal((await asScript('GET', '/connections/setup/x')).status, 403)
    assert.equal((await createClient().get('/connections?owner=personal')).status, 401)
  })

  test('owners manage a workspace\'s connections; members see only the name and status', async () => {
    const { client: member } = await signUpInvited(admin, 'Mem')
    const token = gitlab.createToken(ben, ['read_api'])
    const input = { integrationId: ids.gitlab, owner: 'workspace', token }
    assert.equal((await member.post('/connections', input)).status, 403)
    const created = await admin.post('/connections', input)
    assert.equal(created.status, 201)
    assert.equal(created.body.createdBy, 'Ada Admin')

    const [seen] = await listOf(member, 'workspace')
    assert.deepEqual(Object.keys(seen).sort(), ['id', 'integration', 'method', 'name', 'status'])
    assert.equal((await member.delete(`/connections/${seen.id}`)).status, 403)
    assert.equal((await member.get(`/connections/${seen.id}/repositories`)).status, 403)

    // From another workspace it does not exist, even for an owner there.
    const { client: outsider } = await signUpOwner('Out')
    assert.deepEqual(await listOf(outsider, 'workspace'), [])
    assert.equal((await outsider.delete(`/connections/${seen.id}`)).status, 404)

    // A feature acting for the member may use the workspace's connection, but nobody's personal one.
    const { user, workspace } = (await member.get('/auth/session')).body
    assert.deepEqual((await findConnections({ user, workspace }, 'code')).map((found) => found.connection.id), [seen.id])
  })

  test('a revoked token shows as expired, and a new one for the same account repairs it', async () => {
    const token = github.createToken(ben, [])
    const { id } = (await admin.post('/connections', { integrationId: ids.github, owner: 'personal', token })).body
    github.state.tokens.delete(token)
    const tested = await admin.post(`/connections/${id}/test`)
    assert.equal(tested.body.status, 'expired')
    assert.match(tested.body.lastError, /no longer accepts/)

    const other = await admin.patch(`/connections/${id}`, { token: github.createToken(ada, []) })
    assert.equal(other.body.error.code, 'different_account')
    assert.equal((await row(id)).status, 'expired')
    const repaired = await admin.patch(`/connections/${id}`, { token: github.createToken(ben, []) })
    assert.equal(repaired.body.status, 'active')
    assert.equal(repaired.body.lastError, null)
  })

  test('an unreachable server is "failing", which recovers by itself', async () => {
    const [mine] = await listOf(admin)
    const host = { github, gitlab, forgejo }[mine.integration.provider as 'github']
    host.state.outage = 503
    const failed = (await admin.post(`/connections/${mine.id}/test`)).body
    assert.equal(failed.status, 'failing')
    assert.match(failed.lastError, /503/)
    host.state.outage = null
    assert.equal((await admin.get(`/connections/${mine.id}/repositories`)).status, 200)
    assert.equal((await row(mine.id)).status, 'active')
  })

  test('the daily check tests what is due, once', async () => {
    const [mine] = await listOf(admin)
    const longAgo = new Date(Date.now() - 25 * 60 * 60_000)
    await db.update(connections).set({ lastCheckedAt: longAgo }).where(eq(connections.id, mine.id))
    // Two API instances at once: one does the work.
    const results = await Promise.all([checkDueConnections(), checkDueConnections()])
    assert.equal(results.filter((count) => count === 1).length, 1)
    assert.ok((await row(mine.id)).lastCheckedAt! > longAgo)
    assert.equal(await checkDueConnections(), 0)
  })

  test('an address cannot change under the tokens of those who trusted it', async () => {
    const refused = await admin.patch(`/admin/integrations/${ids.github}`, { baseUrl: gitlab.baseUrl })
    assert.equal(refused.body.error.code, 'in_use')
    // Turning the switch off would leave a plain http address behind.
    assert.equal((await admin.patch(`/admin/integrations/${ids.github}`, { allowPrivateNetwork: false })).status, 400)
  })

  test('a service that is turned off cannot be used or connected', async () => {
    const [mine] = await listOf(admin)
    const address = `/admin/integrations/${mine.integration.id}`
    await admin.patch(address, { enabled: false })
    assert.equal((await admin.get(`/connections/${mine.id}/repositories`)).status, 400)
    assert.equal((await row(mine.id)).status, 'active')
    assert.equal((await admin.post('/connections', { integrationId: mine.integration.id, owner: 'personal', token: 'x' })).status, 404)
    await admin.patch(address, { enabled: true })
  })
})

describe('connecting by signing in', () => {
  test('GitLab and Forgejo round trips connect the account', async () => {
    const { client } = await signUpOwner('Sig')
    for (const host of ['gitlab', 'forgejo'] as const) {
      const landed = await signIn(client, { integrationId: ids[host], owner: 'personal' })
      assert.match(landed, /^\/account\/connected-accounts\?connected=/)
      const connection = (await listOf(client)).find((one: any) => one.id === idIn(landed, 'connected'))
      assert.equal(connection.method, 'oauth')
      assert.equal(connection.accountName, 'ada')
      assert.equal((await client.get(`/connections/${connection.id}/repositories`)).body.repositories.length, 3)

      // Signing in again renews it rather than adding another.
      await signIn(client, { integrationId: ids[host], owner: 'personal' })
      assert.equal((await listOf(client)).filter((one: any) => one.integration.id === ids[host]).length, 1)
    }
  })

  test('a workspace cannot use a person\'s sign-in', async () => {
    const refused = await admin.post('/connections/authorize', { integrationId: ids.gitlab, owner: 'workspace' })
    assert.equal(refused.status, 400)
  })

  test('someone else\'s, a repeated, a cancelled and a misdirected return are refused', async () => {
    const { client } = await signUpOwner('Attacker')
    const { client: victim } = await signUpOwner('Victim')
    const body = { integrationId: ids.gitlab, owner: 'personal' }
    const expired = '/account/connected-accounts?error=expired'
    assert.equal(await signIn(client, body, victim), expired)
    assert.equal(await signIn(client, body, createClient()), expired)
    assert.deepEqual(await listOf(victim), [])

    const started = new URL((await client.post('/connections/authorize', body)).body.redirectTo)
    assert.equal(started.searchParams.get('code_challenge_method'), 'S256')
    const state = started.searchParams.get('state')
    // Another integration's address cannot finish it, and trying uses it up.
    assert.equal((await client.get(`/connect/${ids.forgejo}/callback?code=x&state=${state}`)).location, expired)
    assert.equal((await client.get(`/connect/${ids.gitlab}/callback?code=x&state=${state}`)).location, expired)

    const second = new URL((await client.post('/connections/authorize', body)).body.redirectTo).searchParams.get('state')
    const cancelled = await client.get(`/connect/${ids.gitlab}/callback?error=access_denied&state=${second}`)
    assert.equal(cancelled.location, '/account/connected-accounts?error=denied')
    assert.deepEqual(await listOf(client), [])
  })

  test('two requests at once refresh an old token only once', async () => {
    const { client } = await signUpOwner('Ref')
    const id = idIn(await signIn(client, { integrationId: ids.gitlab, owner: 'personal' }), 'connected')
    await db.update(connections).set({ expiresAt: new Date(Date.now() + 60_000) }).where(eq(connections.id, id))
    gitlab.state.refreshes = 0
    gitlab.state.tokenDelayMs = 100
    const before = (await row(id)).secrets
    const results = await Promise.all([1, 2, 3].map(() => client.get(`/connections/${id}/repositories`)))
    assert.deepEqual(results.map((result) => result.status), [200, 200, 200])
    assert.equal(gitlab.state.refreshes, 1)
    const after = await row(id)
    assert.notEqual(after.secrets, before)
    assert.ok(after.expiresAt!.getTime() > Date.now() + 60 * 60_000)
  })

  test('a token the provider ended early is renewed on the spot', async () => {
    const { client } = await signUpOwner('Early')
    const id = idIn(await signIn(client, { integrationId: ids.forgejo, owner: 'personal' }), 'connected')
    for (const token of forgejo.state.tokens.keys()) if (token.startsWith('access-')) forgejo.state.tokens.delete(token)
    assert.equal((await client.get(`/connections/${id}/repositories`)).status, 200)
    assert.equal((await row(id)).status, 'active')
  })

  test('only a clear refusal ends a sign-in; an outage does not', async () => {
    const { client } = await signUpOwner('End')
    const id = idIn(await signIn(client, { integrationId: ids.gitlab, owner: 'personal' }), 'connected')
    const age = () => db.update(connections).set({ expiresAt: new Date(Date.now() - 1000) }).where(eq(connections.id, id))
    await age()
    gitlab.state.outage = 502
    assert.equal((await client.post(`/connections/${id}/test`)).body.status, 'failing')

    // Wrong client details are the administrator's problem, not a reason to sign in again.
    gitlab.state.outage = null
    const { secret } = gitlab.state.client
    gitlab.state.client.secret = 'changed'
    const misconfigured = (await client.post(`/connections/${id}/test`)).body
    assert.equal(misconfigured.status, 'failing')
    assert.match(misconfigured.lastError, /administrator/)
    gitlab.state.client.secret = secret

    gitlab.state.refreshTokens.clear()
    assert.equal((await client.post(`/connections/${id}/test`)).body.status, 'expired')

    // Signing in as someone else does not repair it; signing in as the same person does.
    const again = { integrationId: ids.gitlab, owner: 'personal', connectionId: id }
    gitlab.state.visitor = ben
    assert.equal(await signIn(client, again), '/account/connected-accounts?error=different_account')
    gitlab.state.visitor = ada
    assert.equal(idIn(await signIn(client, again), 'connected'), id)
    assert.equal((await row(id)).status, 'active')
  })

  test('disconnecting cancels the sign-in where the host can, and says where to look otherwise', async () => {
    const { client } = await signUpOwner('Bye')
    const lab = idIn(await signIn(client, { integrationId: ids.gitlab, owner: 'personal' }), 'connected')
    assert.deepEqual((await client.delete(`/connections/${lab}`)).body, { revoked: true, manageUrl: null })
    assert.equal(gitlab.state.revoked.length, 1)

    const forge = idIn(await signIn(client, { integrationId: ids.forgejo, owner: 'personal' }), 'connected')
    assert.deepEqual((await client.delete(`/connections/${forge}`)).body, {
      revoked: false,
      manageUrl: `${forgejo.baseUrl}/user/settings/applications`,
    })

    // An unreachable host does not stop anyone disconnecting.
    const last = idIn(await signIn(client, { integrationId: ids.gitlab, owner: 'personal' }), 'connected')
    await db.update(connections).set({ expiresAt: new Date(0) }).where(eq(connections.id, last))
    gitlab.state.outage = 500
    assert.equal((await client.delete(`/connections/${last}`)).body.revoked, false)
    assert.deepEqual(await listOf(client), [])
  })
})

describe('the GitHub App', () => {
  const setup = (client: Client, id: string) => client.get(`/connections/setup/${id}`)
  const reposIn = async (client: Client, id: string, installation = 77) =>
    (await client.get(`/connections/setup/${id}/installations/${installation}`)).body
  /** A signed event, delivered as GitHub would: from no browser, with no cookie or origin. */
  async function deliver(event: string, payload: object, secret = github.state.app.webhookSecret) {
    const { app } = await import('../app.ts')
    const body = JSON.stringify(payload)
    const signature = `sha256=${createHmac('sha256', secret).update(body).digest('hex')}`
    const response = await app.request(`/api/webhooks/${ids.github}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-GitHub-Event': event, 'X-Hub-Signature-256': signature },
      body,
    })
    return response.status
  }
  /** Events are handled after they are answered, so wait for the outcome. */
  async function becomes(id: string, status: string) {
    for (let tries = 0; tries < 50; tries++) {
      if ((await row(id)).status === status) return
      await new Promise((resolve) => setTimeout(resolve, 20))
    }
    assert.fail(`The connection is ${(await row(id)).status}, not ${status}.`)
  }

  test('an administrator creates it from Sprout', async () => {
    const offered = async () =>
      (await admin.get('/connections/integrations')).body.integrations.find((one: any) => one.id === ids.github).methods
    assert.deepEqual(await offered(), { personal: ['token'], workspace: ['token'] })

    const started = await admin.post(`/admin/integrations/${ids.github}/github-app`, { public: true, organization: 'acme' })
    assert.match(started.body.action, /\/organizations\/acme\/settings\/apps\/new\?state=/)
    const manifest = JSON.parse(started.body.manifest)
    assert.deepEqual(manifest.default_permissions, {
      metadata: 'read', checks: 'read', statuses: 'read', issues: 'read', pull_requests: 'write', contents: 'write', actions: 'write',
    })
    assert.equal(manifest.public, true)
    assert.match(manifest.callback_urls[0], new RegExp(`/api/connect/${ids.github}/callback$`))
    // GitHub refuses a webhook address it cannot reach, such as this one.
    assert.equal(manifest.hook_attributes, undefined)
    assert.deepEqual(manifest.default_events, [])
    process.env.PUBLIC_URL = 'https://sprout.example.com'
    const reachable = await admin.post(`/admin/integrations/${ids.github}/github-app`, { public: false })
    delete process.env.PUBLIC_URL
    assert.equal(JSON.parse(reachable.body.manifest).hook_attributes.url, `https://sprout.example.com/api/webhooks/${ids.github}`)

    assert.ok(JSON.parse(reachable.body.manifest).default_events.includes('pull_request_review'))

    const posted = await fetch(started.body.action, {
      method: 'POST',
      redirect: 'manual',
      body: new URLSearchParams({ manifest: started.body.manifest }),
    })
    const returned = asPath(posted.headers.get('location')!)
    // It works once.
    assert.equal((await admin.get(returned)).location, `/admin/integrations?created=${ids.github}`)
    assert.equal((await admin.get(returned)).location, '/admin/integrations?error=expired')

    assert.deepEqual(await offered(), { personal: ['oauth', 'token'], workspace: ['app', 'token'] })
    const tested = await admin.post(`/admin/integrations/${ids.github}/test`)
    assert.match(tested.body.message, /the GitHub App works/)
    const stored = (await admin.get('/admin/integrations')).body.integrations.find((one: any) => one.id === ids.github)
    assert.equal(stored.app.name, 'sprout-test')
  })

  test('people sign in through it, and their tokens refresh', async () => {
    const { client } = await signUpOwner('Hub')
    const id = idIn(await signIn(client, { integrationId: ids.github, owner: 'personal' }), 'connected')
    const nothing = (await client.get(`/connections/${id}/repositories`)).body
    assert.deepEqual(nothing.repositories, [])
    assert.match(nothing.note, /not installed/)

    github.state.installations.push({ id: 77, account: acme, suspended: false, repositoryIds: [1, 2, 3], members: ['ada', 'ben'] })
    // Only what the app and the person can both see: not payroll, nor ada's own notes.
    await db.update(connections).set({ expiresAt: new Date(0) }).where(eq(connections.id, id))
    const listed = (await client.get(`/connections/${id}/repositories`)).body
    assert.deepEqual(listed.repositories.map((repo: any) => repo.name), ['acme/website', 'acme/api'])

    // GitHub answers a refused refresh with a 200.
    github.state.refreshTokens.clear()
    await db.update(connections).set({ expiresAt: new Date(0) }).where(eq(connections.id, id))
    assert.equal((await client.post(`/connections/${id}/test`)).body.status, 'expired')
  })

  let workspaceConnection = ''

  test('an owner connects a workspace, choosing only from repositories they can see', async () => {
    const landed = await signIn(admin, { integrationId: ids.github, owner: 'workspace' })
    assert.match(landed, /^\/settings\/integrations\?setup=/)
    const id = idIn(landed, 'setup')
    const { body } = await setup(admin, id)
    assert.deepEqual(body.installations, [{ id: '77', accountName: 'acme', suspended: false }])
    assert.equal(body.installUrl, `${github.baseUrl}/github-apps/sprout-test/installations/new`)
    const offered = await reposIn(admin, id)
    assert.deepEqual(offered.repositories.map((repo: any) => repo.name), ['acme/website', 'acme/api'])

    // Neither a repository they cannot see nor another installation can be asked for by id.
    github.state.installations.push({ id: 78, account: ben, suspended: false, repositoryIds: [3], members: ['ben'] })
    const choose = (body: object) => admin.post(`/connections/setup/${id}`, body)
    assert.equal((await choose({ installationId: '77', repositoryIds: ['2', '3'] })).status, 404)
    assert.equal((await choose({ installationId: '78', repositoryIds: ['3'] })).status, 404)
    // The setup belongs to the person who started it.
    const { client: other } = await signUpOwner('Other')
    assert.equal((await setup(other, id)).status, 404)

    const created = await choose({ installationId: '77', repositoryIds: ['2'] })
    assert.equal(created.status, 201)
    assert.equal(created.body.accountName, 'acme')
    assert.equal(created.body.repositoryCount, 1)
    workspaceConnection = created.body.id
    // Their own token was only for choosing: it is cancelled, and nothing of it is kept.
    assert.equal(github.state.revoked.length, 1)
    assert.equal((await row(workspaceConnection)).secrets, null)
    assert.equal((await setup(admin, id)).status, 404)

    // The installation has three repositories, but the token only reaches the chosen one.
    const listed = (await admin.get(`/connections/${workspaceConnection}/repositories`)).body
    assert.deepEqual(listed.repositories.map((repo: any) => repo.name), ['acme/api'])
  })

  test('a member cannot start or finish a workspace setup', async () => {
    const { client: member } = await signUpInvited(admin, 'Mem Two')
    assert.equal((await member.post('/connections/authorize', { integrationId: ids.github, owner: 'workspace' })).status, 403)
  })

  test('changing the repositories keeps those the person cannot see', async () => {
    // Ben, another owner's view, had chosen payroll as well.
    await db.update(connections).set({ config: { installationId: '77', repositoryIds: ['2', '3'] } }).where(eq(connections.id, workspaceConnection))
    const id = idIn(await signIn(admin, { integrationId: ids.github, owner: 'workspace', connectionId: workspaceConnection }), 'setup')
    assert.deepEqual((await reposIn(admin, id)).selected, ['2'])
    const changed = await admin.post(`/connections/setup/${id}`, { installationId: '77', repositoryIds: ['1'] })
    assert.equal(changed.body.id, workspaceConnection)
    assert.deepEqual((await row(workspaceConnection)).config.repositoryIds, ['1', '3'])
  })

  test('events with a wrong signature are refused', async () => {
    assert.equal(await deliver('installation', { action: 'deleted', installation: { id: 77 } }, 'guess'), 401)
    const { app } = await import('../app.ts')
    const unsigned = await app.request(`/api/webhooks/${ids.github}`, { method: 'POST', body: '{}' })
    assert.equal(unsigned.status, 401)
    // The same for an integration that takes no events, or does not exist.
    for (const id of [ids.gitlab, '00000000-0000-4000-8000-000000000000', 'x']) {
      assert.equal((await app.request(`/api/webhooks/${id}`, { method: 'POST', body: '{}' })).status, 401)
    }
  })

  test('suspending and uninstalling the app updates the connection', async () => {
    const installation = github.state.installations[0]
    const event = (action: string) => deliver('installation', { action, installation: { id: 77 } })
    // An event is only a hint: with the app still installed, a claim that it is gone changes nothing.
    assert.equal(await event('deleted'), 202)
    await new Promise((resolve) => setTimeout(resolve, 100))
    assert.equal((await row(workspaceConnection)).status, 'active')

    installation.suspended = true
    await event('suspend')
    await becomes(workspaceConnection, 'failing')
    assert.match((await row(workspaceConnection)).lastError!, /suspended/)
    installation.suspended = false
    await event('unsuspend')
    await becomes(workspaceConnection, 'active')

    github.state.installations.shift()
    await event('deleted')
    await becomes(workspaceConnection, 'expired')
    assert.match((await row(workspaceConnection)).lastError!, /uninstalled/)
  })

  test('someone withdrawing their sign-in updates their own connection', async () => {
    const { client } = await signUpOwner('Gone')
    const id = idIn(await signIn(client, { integrationId: ids.github, owner: 'personal' }), 'connected')
    github.state.refreshTokens.clear()
    for (const token of github.state.tokens.keys()) if (token.startsWith('access-')) github.state.tokens.delete(token)
    assert.equal(await deliver('github_app_authorization', { action: 'revoked', sender: { id: ada.id } }), 202)
    await becomes(id, 'expired')
  })

  test('replacing the app asks everyone who used the old one to reconnect', async () => {
    const { client } = await signUpOwner('Old')
    const id = idIn(await signIn(client, { integrationId: ids.github, owner: 'personal' }), 'connected')
    const started = await admin.post(`/admin/integrations/${ids.github}/github-app`, { public: false })
    const state = new URL(started.body.action).searchParams.get('state')
    await admin.get(`/connect/${ids.github}/app-created?code=manifest-code&state=${state}`)
    assert.equal((await row(id)).status, 'expired')
  })
})

describe('stored secrets', () => {
  test('changing the key re-encrypts them, after which the old one is not needed', async () => {
    const { client } = await signUpOwner('Rot')
    const id = idIn(await signIn(client, { integrationId: ids.gitlab, owner: 'personal' }), 'connected')
    const next = newKey()
    Object.assign(process.env, { SPROUT_SECRET_KEY: next, SPROUT_SECRET_KEY_PREVIOUS: KEY })
    assert.equal((await admin.get('/admin/integrations')).body.encryption.previousKey, 'in_use')
    assert.ok((await reencryptConnectionSecrets()) >= 4)
    assert.equal((await admin.get('/admin/integrations')).body.encryption.previousKey, 'unused')
    delete process.env.SPROUT_SECRET_KEY_PREVIOUS
    assert.equal(await reencryptConnectionSecrets(), 0)
    assert.equal((await client.get(`/connections/${id}/repositories`)).status, 200)

    // With a key that cannot read them, connections fail with a reason and recover when it returns.
    process.env.SPROUT_SECRET_KEY = newKey()
    const failed = (await client.post(`/connections/${id}/test`)).body
    assert.equal(failed.status, 'failing')
    assert.match(failed.lastError, /encryption key/)
    process.env.SPROUT_SECRET_KEY = next
    assert.equal((await client.post(`/connections/${id}/test`)).body.status, 'active')
    Object.assign(process.env, { SPROUT_SECRET_KEY: KEY, SPROUT_SECRET_KEY_PREVIOUS: next })
    await reencryptConnectionSecrets()
  })

  test('credentials copied into another person\'s row cannot be used', async () => {
    const { client } = await signUpOwner('Thief')
    const token = gitlab.createToken(ben, ['read_api'])
    const { id } = (await client.post('/connections', { integrationId: ids.gitlab, owner: 'personal', token })).body
    const victim = (await db.select().from(connections).where(eq(connections.integrationId, ids.gitlab))).find((one) => one.id !== id)!
    await db.update(connections).set({ secrets: victim.secrets }).where(eq(connections.id, id))
    await assert.rejects(useConnection(id, async () => 'used'), /cannot be read/)
  })

  test('no response contains a credential, plain or encrypted', async () => {
    const secrets = [
      ...[github, gitlab, forgejo].flatMap((host) => [
        host.state.client.secret,
        host.state.app.webhookSecret,
        host.state.app.pem.split('\n')[1],
        ...host.state.tokens.keys(),
        ...host.state.revoked,
      ]),
      ...(await db.select({ value: connections.secrets }).from(connections)).map((one) => one.value),
      ...(await db.select({ value: integrations.secrets }).from(integrations)).map((one) => one.value),
    ].filter((value): value is string => Boolean(value))
    assert.ok(secrets.length > 20 && transcript.length > 80)
    for (const text of transcript) {
      for (const secret of secrets) assert.ok(!text.includes(secret), text)
      assert.ok(!/"(secrets|clientSecret|accessToken|refreshToken|privateKey|webhookSecret)"/.test(text), text)
    }
  })

  test('removing a service removes its connections', async () => {
    assert.equal((await admin.delete(`/admin/integrations/${ids.gitlab}`)).status, 204)
    assert.equal(await db.$count(connections, eq(connections.integrationId, ids.gitlab)), 0)
  })
})
