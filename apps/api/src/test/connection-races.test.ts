/** What happens when an integration or a workspace's choice changes while a provider is still answering. */
import assert from 'node:assert/strict'
import { createHmac, randomBytes } from 'node:crypto'
import { after, afterEach, before, beforeEach, describe, test } from 'node:test'
import { eq } from 'drizzle-orm'
import { type CodeHostStandIn, startCodeHost } from './code-host.ts'
import { type Client, closeDatabase, signUpOwner } from './helpers.ts'

// Loaded after the helpers, which choose the test database.
const { github: githubProvider } = await import('../connections/providers/github.ts')
const { db } = await import('../db/client.ts')
const { connectionAttempts, connections, integrations } = await import('../db/schema.ts')

const ada = { id: 11, login: 'ada' }
const acme = { id: 900, login: 'acme' }
const EXPIRED = '/account/connected-accounts?error=expired'
const WORKSPACE_EXPIRED = '/settings/integrations?error=expired'

let github: CodeHostStandIn
let gitlab: CodeHostStandIn
let admin: Client
/** The integration under test. Each test has its own. */
let id = ''

before(async () => {
  process.env.SPROUT_SECRET_KEY = randomBytes(32).toString('base64')
  ;[github, gitlab] = await Promise.all([startCodeHost('github'), startCodeHost('gitlab')])
  github.state.repos.push(
    { id: 1, name: 'acme/website', private: false, readers: ['ada'] },
    { id: 2, name: 'acme/api', private: true, readers: ['ada'] },
    { id: 3, name: 'acme/payroll', private: true, readers: ['ben'] },
  )
  github.state.installations.push({ id: 77, account: acme, suspended: false, repositoryIds: [1, 2, 3], members: ['ada'] })
})
after(async () => {
  await Promise.all([github.stop(), gitlab.stop()])
  await closeDatabase()
})
beforeEach(async () => {
  // Someone new each time, so the limit on connecting is not shared. The first is the administrator.
  const { client } = await signUpOwner('Ada')
  admin ??= client
  for (const host of [github, gitlab]) Object.assign(host.state, { visitor: ada, beforeAnswer: null, requests: [] })
})
afterEach(async () => {
  await db.delete(integrations)
})

const asPath = (address: string) => new URL(address).pathname.replace(/^\/api/, '') + new URL(address).search
const idIn = (landed: string, name: string) => new URL(landed, 'http://sprout').searchParams.get(name)!
const saved = () => db.select().from(connections).where(eq(connections.integrationId, id))
const pending = () => db.select().from(connectionAttempts).where(eq(connectionAttempts.integrationId, id))
const integration = async () => (await db.select().from(integrations).where(eq(integrations.id, id)))[0]
const move = (host: CodeHostStandIn) => admin.patch(`/admin/integrations/${id}`, { baseUrl: `${host.baseUrl}/moved` })

async function addGitLab() {
  const added = await admin.post('/admin/integrations', {
    provider: 'gitlab', name: 'GitLab', baseUrl: gitlab.baseUrl, allowPrivateNetwork: true,
    clientId: gitlab.state.client.id, clientSecret: gitlab.state.client.secret,
  })
  assert.equal(added.status, 201)
  id = added.body.id
}
async function startApp() {
  const started = await admin.post(`/admin/integrations/${id}/github-app`, { public: false })
  const state = new URL(started.body.action).searchParams.get('state')
  return () => admin.get(`/connect/${id}/app-created?code=manifest-code&state=${state}`)
}
async function addGitHub({ withApp = true } = {}) {
  const added = await admin.post('/admin/integrations', { provider: 'github', name: 'GitHub', baseUrl: github.baseUrl, allowPrivateNetwork: true })
  assert.equal(added.status, 201)
  id = added.body.id
  if (withApp) assert.equal((await (await startApp())()).location, `/admin/integrations?created=${id}`)
}

/** Goes to the provider and stops just before coming back. Returns the last step. */
async function leave(client: Client, owner: 'personal' | 'workspace') {
  const started = await client.post('/connections/authorize', { integrationId: id, owner })
  assert.equal(started.status, 200, JSON.stringify(started.body))
  const visited = await fetch(started.body.redirectTo, { redirect: 'manual' })
  return async () => (await client.get(asPath(visited.headers.get('location')!))).location!
}
const startChoice = async (client: Client) => idIn(await (await leave(client, 'workspace'))(), 'setup')
const choose = (client: Client, choice: string, repositoryIds: string[]) =>
  client.post(`/connections/setup/${choice}`, { installationId: '77', repositoryIds })

/** Does something once, after the provider got a request and before it answers. */
function during(host: CodeHostStandIn, ending: string, act: () => Promise<unknown>) {
  let done = false
  host.state.beforeAnswer = async (path) => {
    if (done || !path.endsWith(ending)) return
    done = true
    await act()
  }
  return () => assert.ok(done, `Nothing asked for ${ending}.`)
}
/** Holds requests back until this many have arrived, so that all of them pass the first checks. */
function together(host: CodeHostStandIn, ending: string, expected: number) {
  let waiting = 0
  let release = () => {}
  const everyone = new Promise<void>((resolve) => (release = resolve))
  host.state.beforeAnswer = async (path) => {
    if (!path.endsWith(ending)) return
    if (++waiting === expected) release()
    await everyone
  }
}

describe('changing the address while someone is connecting', () => {
  test('a token tried on the old server is not saved for the new one', async () => {
    await addGitLab()
    const { client } = await signUpOwner('Pat')
    const token = gitlab.createToken(ada, ['read_api'])
    const happened = during(gitlab, '/user', async () => assert.equal((await move(gitlab)).status, 200))
    const refused = await client.post('/connections', { integrationId: id, owner: 'personal', token })
    happened()
    assert.equal(refused.status, 409)
    assert.equal(refused.body.error.code, 'integration_changed')
    assert.deepEqual(await saved(), [])
  })

  test('nor when the service is turned off, or private addresses stop being allowed', async () => {
    const token = gitlab.createToken(ada, ['read_api'])
    for (const change of [{ enabled: false }, { allowPrivateNetwork: false }]) {
      await addGitLab()
      // Directly, because a plain http stand-in cannot have the switch turned off.
      during(gitlab, '/user', () => db.update(integrations).set(change).where(eq(integrations.id, id)))
      assert.equal((await admin.post('/connections', { integrationId: id, owner: 'personal', token })).status, 409)
      assert.deepEqual(await saved(), [])
      await db.delete(integrations)
    }
  })

  test('at the same moment, one of the two wins', async () => {
    const { client } = await signUpOwner('Race')
    const token = gitlab.createToken(ada, ['read_api'])
    for (let round = 0; round < 8; round++) {
      await addGitLab()
      const [connected, moved] = await Promise.all([
        client.post('/connections', { integrationId: id, owner: 'personal', token }),
        new Promise((resolve) => setTimeout(resolve, round * 4)).then(() => move(gitlab)),
      ])
      assert.notEqual(connected.status === 201, moved.status === 200, `${connected.status} and ${moved.status}`)
      assert.equal((await saved()).length, connected.status === 201 ? 1 : 0)
      await db.delete(integrations)
    }
  })

  test('a sign-in that is under way ends, and its code goes to neither server', async () => {
    await addGitLab()
    const comeBack = await leave(admin, 'personal')
    assert.equal((await pending()).length, 1)
    assert.equal((await move(gitlab)).status, 200)
    assert.deepEqual(await pending(), [])
    gitlab.state.requests = []
    assert.equal(await comeBack(), EXPIRED)
    assert.deepEqual(gitlab.state.requests, [])
  })

  test('a sign-in whose code is being swapped is not saved', async () => {
    await addGitLab()
    const comeBack = await leave(admin, 'personal')
    const happened = during(gitlab, '/oauth/token', async () => assert.equal((await move(gitlab)).status, 200))
    assert.equal(await comeBack(), EXPIRED)
    happened()
    assert.deepEqual(await saved(), [])
  })

  test('a different client ID ends sign-ins under way; a new name does not', async () => {
    await addGitLab()
    await leave(admin, 'personal')
    await admin.patch(`/admin/integrations/${id}`, { name: 'Our GitLab' })
    assert.equal((await pending()).length, 1)
    await admin.patch(`/admin/integrations/${id}`, { clientId: 'other', clientSecret: 'other-secret' })
    assert.deepEqual(await pending(), [])
  })

  test('a workspace setup ends, along with the token it kept', async () => {
    await addGitHub()
    const choice = await startChoice(admin)
    assert.ok((await pending())[0].secrets)
    assert.equal((await move(github)).status, 200)
    assert.deepEqual(await pending(), [])
    github.state.requests = []
    assert.equal((await choose(admin, choice, ['1'])).status, 404)
    assert.deepEqual(github.state.requests, [])
  })

  test('a workspace setup is not begun with a token from the old server', async () => {
    await addGitHub()
    const comeBack = await leave(admin, 'workspace')
    const happened = during(github, '/access_token', () => move(github))
    assert.equal(await comeBack(), WORKSPACE_EXPIRED)
    happened()
    assert.deepEqual(await pending(), [])
  })

  test('repositories chosen on the old server are not saved', async () => {
    await addGitHub()
    const choice = await startChoice(admin)
    const happened = during(github, '/access_tokens', () => move(github))
    assert.equal((await choose(admin, choice, ['1'])).status, 409)
    happened()
    assert.deepEqual(await saved(), [])
  })

  test('an app created on the old server is not used for the new one', async () => {
    await addGitHub({ withApp: false })
    const finish = await startApp()
    const happened = during(github, '/conversions', () => move(github))
    assert.match((await finish()).location!, /error=expired/)
    happened()
    const { config, secrets, baseUrl } = await integration()
    assert.deepEqual([config, secrets, baseUrl], [{}, null, `${github.baseUrl}/moved`])
  })

  test('replacing the app ends setups under way', async () => {
    await addGitHub()
    const choice = await startChoice(admin)
    await (await startApp())()
    assert.equal((await choose(admin, choice, ['1'])).status, 404)
  })
})

describe('choosing repositories more than once', () => {
  test('one choice sent twice at once is saved once', async () => {
    await addGitHub()
    const choice = await startChoice(admin)
    together(github, '/access_tokens', 2)
    const statuses = (await Promise.all([choose(admin, choice, ['1']), choose(admin, choice, ['2'])])).map(({ status }) => status)
    assert.deepEqual(statuses.sort(), [201, 404])
    assert.equal((await saved()).length, 1)
    assert.deepEqual(await pending(), [])
  })

  test('two setups finished at once share one connection', async () => {
    await addGitHub()
    const choices = [await startChoice(admin), await startChoice(admin)]
    together(github, '/access_tokens', 2)
    const results = await Promise.all(choices.map((choice) => choose(admin, choice, ['1'])))
    assert.deepEqual(results.map(({ status }) => status), [201, 201])
    assert.equal(results[0].body.id, results[1].body.id)
    assert.equal((await saved()).length, 1)
  })

  test('what another owner saves meanwhile is not lost, and the choice can be sent again', async () => {
    await addGitHub()
    await choose(admin, await startChoice(admin), ['2'])
    const [existing] = await saved()
    const choice = await startChoice(admin)
    // Payroll, which Ada cannot see.
    during(github, '/access_tokens', () =>
      db.update(connections).set({ config: { installationId: '77', repositoryIds: ['2', '3'] } }).where(eq(connections.id, existing.id)),
    )
    const refused = await choose(admin, choice, ['1'])
    assert.equal(refused.body.error.code, 'choice_changed')
    assert.deepEqual((await saved())[0].config.repositoryIds, ['2', '3'])
    assert.equal((await choose(admin, choice, ['1'])).status, 201)
    assert.deepEqual((await saved())[0].config.repositoryIds, ['1', '3'])
  })

  test('the database itself refuses a second connection to an installation', async () => {
    await addGitHub()
    await choose(admin, await startChoice(admin), ['1'])
    const [{ id: _, ...copy }] = await saved()
    await assert.rejects(db.insert(connections).values(copy), (error: any) => error.cause.constraint === 'connections_installation_unique')
    // Tokens are not limited, and neither is another installation.
    await db.insert(connections).values({ ...copy, method: 'token' })
    await db.insert(connections).values({ ...copy, config: { installationId: '78', repositoryIds: ['1'] } })
  })
})

describe('GitHub\'s event signature', () => {
  const body = Buffer.from('{"zen":"Keep it logically awesome."}')
  const digest = createHmac('sha256', 'secret').update(body).digest('hex')
  const verify = (signature?: string) =>
    githubProvider.webhook!.verify(new Headers(signature === undefined ? {} : { 'x-hub-signature-256': signature }), body, 'secret')

  test('only the right one in the right form is accepted', () => {
    assert.equal(verify(`sha256=${digest}`), true)
    const wrong = [
      undefined,
      '',
      digest,
      `sha1=${digest}`,
      `sha256=${digest.slice(2)}`,
      `sha256=${digest}00`,
      `sha256=${'0'.repeat(64)}`,
      `sha256=${'z'.repeat(64)}`,
      // As many characters as the right one, but more bytes. Comparing these used to throw.
      `sha256=${'é'.repeat(64)}`,
      `sha256=${digest.slice(1)}é`,
    ]
    for (const signature of wrong) assert.equal(verify(signature), false, signature)
  })

  test('a malformed one is answered like any wrong one', async () => {
    await addGitHub()
    const { app } = await import('../app.ts')
    const response = await app.request(`/api/webhooks/${id}`, {
      method: 'POST',
      headers: { 'X-GitHub-Event': 'ping', 'X-Hub-Signature-256': `sha256=${'é'.repeat(64)}` },
      body: '{}',
    })
    assert.equal(response.status, 401)
  })
})
