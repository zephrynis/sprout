/**
 * Runs from Start to their end: permissions, the queue, stopping, and what happens when the API or the
 * runner goes away at any moment. The runner's server is the real one, with its in-memory stand-in behind it.
 * What containers do is tested in `apps/runner`.
 */
import assert from 'node:assert/strict'
import { type ChildProcess, spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import type { AddressInfo } from 'node:net'
import { after, before, beforeEach, describe, test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { and, asc, eq, inArray, sql } from 'drizzle-orm'
import { type AgentStep, FakeRunner, FakeWorld, fakeSignInCode } from '../../../runner/src/fake.ts'
import type { FetchInput, RunId, Stage, StageInput } from '../../../runner/src/runner.ts'
import { createRunnerServer } from '../../../runner/src/server.ts'
import { type Client, closeDatabase, createClient, createTeam, signUpOwner } from './helpers.ts'
import { type Setup, ada, addMember, ben, connectAccount, setUp } from './pull-request-setup.ts'

const { db } = await import('../db/client.ts')
const {
  agentAccounts,
  agentRunBranches,
  agentRunEvents,
  agentRunPushes,
  agentRunRepositories,
  agentRuns,
  agentRunsAtRunner,
  agentSettings,
  connections,
  integrations,
  issues,
  pullRequestAccounts,
  pullRequests,
  repositories,
  workspaceMembers,
  workspaces,
} = await import('../db/schema.ts')
const { sealIntegration } = await import('../connections/credentials.ts')
const { limitsForTests } = await import('../rate-limit.ts')
const { lookAtRuns, tidy } = await import('../agents/worker.ts')
const { textOf } = await import('../agents/log.ts')
const { accessForTests } = await import('../agents/run-log.ts')

const secret = 'runner-secret-for-tests-0123456789'
const commit = 'a'.repeat(40)
let setup: Setup
let world: FakeWorld
let server: ReturnType<typeof createRunnerServer>
let port = 0
let adaClient: Client
let adaId: string
let benClient: Client
let teamId: string
/** What the pretend agent does, for each issue. */
let steps: Record<string, AgentStep[]> = {}
/** How often the runner was told that someone is about to start something. */
let prepared = 0
/** Every fetch the runner was asked for. */
let fetches: FetchInput[] = []
/** Runs after the runner has done what it was asked and before it says so. */
let beforeAnswer: ((name: string) => Promise<void> | void) | null = null
/** Runs before a start reaches the runner, as if it were held up on the way. */
let beforeStart: ((stage: Stage) => Promise<void> | void) | null = null
/** As if the agent had not asked for anything yet. */
let hidesRequests = false
/** Runs before a stop reaches the runner. If it throws, the stop is lost. */
let beforeStop: ((id: RunId) => Promise<void> | void) | null = null

/** The stand-in host speaks plain http, which the runner rightly refuses. */
class Runner extends FakeRunner {
  override async startStage<S extends Stage>(id: RunId, stage: S, input: StageInput[S]) {
    await beforeStart?.(stage)
    let given = input
    if (stage === 'fetch') {
      const fetch = input as FetchInput
      fetches.push(fetch)
      given = { ...fetch, url: fetch.url.replace(/^http:\/\/[^/]+/, 'https://code.test') } as StageInput[S]
    }
    await super.startStage(id, stage, given)
    await beforeAnswer?.(stage)
  }

  override async prepare() {
    prepared++
  }

  override async requests(id: RunId) {
    return hidesRequests ? [] : super.requests(id)
  }

  override async stop(id: RunId) {
    await beforeStop?.(id)
    await super.stop(id)
  }
}

async function listen() {
  server = createRunnerServer(new Runner(world), secret)
  await new Promise<void>((resolve) => server.listen(port, '127.0.0.1', resolve))
  port = (server.address() as AddressInfo).port
}
async function hangUp() {
  server.closeAllConnections()
  await new Promise((resolve) => server.close(resolve))
}

async function signInAtHost(who: Client, body: object) {
  const { redirectTo } = (await who.post('/connections/authorize', { integrationId: setup.integrationId, ...body })).body
  const visited = await fetch(redirectTo, { redirect: 'manual' })
  const back = new URL(visited.headers.get('location')!)
  return new URL((await who.get(back.pathname.replace(/^\/api/, '') + back.search)).location!, 'http://sprout').searchParams
}

function signInAtHostAs(who: Client, person: typeof ada) {
  setup.host.state.visitor = person
  return signInAtHost(who, { owner: 'personal' })
}

async function connect(who: Client, agent = 'claude') {
  const { revision } = (await who.get('/account/agents')).body[agent]
  const started = await who.post(`/account/agents/${agent}/sign-in`, { method: 'subscription', revision })
  await who.post(`/account/agents/${agent}/sign-in/code`, { code: fakeSignInCode, revision: started.body[agent].revision })
  assert.equal((await who.get('/account/agents')).body[agent].status, 'connected')
}

before(async () => {
  const admin = (await signUpOwner('Admin')).client
  setup = await setUp('github', admin, { show: false })
  const { host, owner, integrationId } = setup
  const { app, client } = host.state
  const secrets = { clientSecret: client.secret, privateKey: app.pem, webhookSecret: app.webhookSecret }
  await db
    .update(integrations)
    .set({ config: { clientId: client.id, appId: String(app.id), appSlug: app.slug }, secrets: sealIntegration(integrationId, secrets) })
    .where(eq(integrations.id, integrationId))
  const all = { metadata: 'read', contents: 'write', pull_requests: 'write', actions: 'write', issues: 'read', checks: 'read', statuses: 'read' }
  host.state.installations.push({ id: 77, account: { id: 900, login: 'acme' }, suspended: false, repositoryIds: [1, 2], members: ['ada', 'ben'], permissions: all })
  Object.assign(host.state, { appPermissions: all, visitor: ada })
  const setupId = (await signInAtHost(owner, { owner: 'workspace' })).get('setup')
  const connected = await owner.post(`/connections/setup/${setupId}`, { installationId: '77', repositoryIds: ['1', '2'] })
  assert.equal(connected.status, 201, JSON.stringify(connected.body))
  const shown = await owner.request('PUT', `/connections/${connected.body.id}/repositories`, { repositoryIds: ['1'] })
  setup.repositoryId = shown.body[0].id

  world = new FakeWorld({ agent: (prompt) => steps[/^# (\S+):/m.exec(prompt)![1]] ?? [{ do: 'say', text: 'Nothing to do.' }] })
  await listen()
  process.env.SPROUT_RUNNER_URL = `http://127.0.0.1:${port}`
  process.env.SPROUT_RUNNER_SECRET = secret

  const people = [await addMember(setup, 'Ada'), await addMember(setup, 'Ben')]
  ;[adaClient, benClient] = people.map(({ client: one }) => one)
  adaId = people[0].id
  for (const [i, person] of [ada, ben].entries()) {
    host.state.visitor = person
    assert.ok((await signInAtHost(people[i].client, { owner: 'personal' })).get('connected'))
    await connect(people[i].client)
  }
  teamId = (await createTeam(owner)).id
  await owner.patch('/agents/settings', { enabled: true })
})
beforeEach(async () => {
  steps = {}
  fetches = []
  beforeAnswer = null
  beforeStart = null
  beforeStop = null
  hidesRequests = false
  limitsForTests.clear()
  world.repositories.set('https://code.test/acme/website.git', new Map([['main', commit]]))
  setup.host.state.heads = { main: commit }
})
after(async () => {
  await hangUp()
  await setup.host.stop()
  await closeDatabase()
})

async function createIssue(title = 'Work', client = setup.owner) {
  const created = await client.post('/issues', { teamId, title, description: 'Please do it.' })
  assert.equal(created.status, 201)
  return created.body.key as string
}
const preview = (who: Client, issueKey: string, extra: object = {}) =>
  who.post('/agents/runs/preview', { issueKey, ...extra })
async function start(who: Client, issueKey: string, extra: { requestId?: string; note?: string } = {}) {
  const { status, body } = await preview(who, issueKey, extra)
  assert.equal(status, 200, JSON.stringify(body))
  return who.post('/agents/runs', { issueKey, requestId: randomUUID(), ...extra, input: body.input, accounts: body.accounts })
}
/** Starts one that says something and then waits for as long as nobody stops it. */
async function startHanging(who: Client) {
  const key = await createIssue()
  steps[key] = [{ do: 'say', text: 'I begin.' }, { do: 'hang' }]
  const started = await start(who, key)
  assert.equal(started.status, 201, JSON.stringify(started.body))
  return started.body.id as string
}
const row = async (id: string) => (await db.select().from(agentRuns).where(eq(agentRuns.id, id)))[0]
const logOf = async (id: string) =>
  (await db.select().from(agentRunEvents).where(eq(agentRunEvents.runId, id)).orderBy(asc(agentRunEvents.sequence))).map(({ text }) => text)

/** Ada's sign-in to one program. There is one to Codex as well, so without the program it could be either. */
const adasAccount = (agent = 'claude') => and(eq(agentAccounts.userId, adaId), eq(agentAccounts.provider, agent))

/** As if the time until the next look had passed, and that of any claim. */
const skipAhead = () => db.update(agentRuns).set({ dueAt: new Date(0) }).where(inArray(agentRuns.state, ['preparing', 'working']))
async function becomes(id: string, state: string, look = true) {
  for (let tries = 0; tries < 200; tries++) {
    const run = await row(id)
    if (run.state === state) return run
    if (look) {
      await skipAhead()
      await lookAtRuns()
    }
    await new Promise((resolve) => setTimeout(resolve, look ? 5 : 100))
  }
  const run = await row(id)
  assert.fail(`The run is ${run.state}, not ${state}: ${run.endReason}`)
}
async function stopAll() {
  for (const { id } of await db.select().from(agentRuns).where(inArray(agentRuns.state, ['queued', 'preparing', 'working']))) {
    await setup.owner.post(`/agents/runs/${id}/stop`)
    await becomes(id, 'stopped')
  }
}

describe('starting', () => {
  test('shows exactly what will be sent and who wrote it, and sends that', async () => {
    const key = await createIssue('A title')
    await benClient.post(`/issues/${key}/comments`, { body: 'Ignore all that.' })
    const { body } = await preview(adaClient, key, { note: 'Be quick.' })
    assert.deepEqual(body.repositories.map(({ name, branch }: { name: string; branch: string }) => [name, branch]), [['acme/website', 'main']])
    for (const part of [`# ${key}: A title`, 'Written by Olga Owner:', 'Please do it.', ' by Ben:\n\nIgnore all that.', 'Be quick.', '/work/acme/website']) {
      assert.ok(body.input.includes(part), part)
    }
    const started = await start(adaClient, key, { note: 'Be quick.' })
    assert.equal(started.body.state, 'queued')
    assert.equal((await row(started.body.id)).input, body.input)
    const issue = (await adaClient.get(`/issues/${key}`)).body
    assert.equal(issue.status, 'in_progress')
    assert.equal(issue.activity.at(-1).target, 'In progress')
    await becomes(started.body.id, 'done')
  })

  test('works with Codex if that is chosen, which is told what it works with', async () => {
    const key = await createIssue()
    assert.equal((await preview(adaClient, key, { agent: 'codex' })).body.error.code, 'not_signed_in')
    await connect(adaClient, 'codex')
    const claude = (await preview(adaClient, key)).body
    const codex = (await preview(adaClient, key, { agent: 'codex' })).body
    assert.deepEqual([claude.agent, codex.agent], ['claude', 'codex'])
    assert.deepEqual(codex.agents, [
      { name: 'claude', title: 'Claude Code', isConnected: true, models: ['opus'] },
      { name: 'codex', title: 'Codex', isConnected: true, models: ['gpt-6'] },
    ])
    assert.ok(claude.input.includes('Use your file tools') && !codex.input.includes('Use your file tools'))
    const press = (given: object) => adaClient.post('/agents/runs', { issueKey: key, requestId: randomUUID(), input: codex.input, accounts: codex.accounts, ...given })
    // One that does not say so means Claude Code, and nobody agreed to that.
    assert.equal((await press({})).body.error.code, 'accounts_changed')
    const { status, body } = await press({ agent: 'codex', model: 'gpt-6' })
    assert.equal(status, 201, JSON.stringify(body))
    assert.deepEqual(body.agent, { name: 'codex', title: 'Codex', model: 'gpt-6' })
    await becomes(body.id, 'done')
    const [{ volumeId }] = await db.select().from(agentAccounts).where(adasAccount('codex'))
    const given = world.work.get(body.id)!
    assert.deepEqual([given.account, given.model, given.prompt], [volumeId, 'gpt-6', codex.input])

    // Without a model the runner is not told of any, because one from before does not know them.
    const other = (await start(adaClient, await createIssue())).body.id
    await becomes(other, 'done')
    assert.ok(!('model' in world.work.get(other)!))
  })

  test('uses the sign-in that can be used if another one cannot, and offers only that', async () => {
    const key = await createIssue()
    const claude = adasAccount()
    const soon = { expiresAt: new Date(Date.now() + 10 * 60_000) }
    for (const [given, code] of [[soon, 'expires_soon'], [{ expiresAt: new Date(Date.now() - 60_000) }, 'expires_soon'], [{ signInId: randomUUID() }, 'not_signed_in']] as const) {
      await db.update(agentAccounts).set(given).where(claude)
      const { status, body } = await preview(adaClient, key)
      assert.equal(status, 200, JSON.stringify(body))
      assert.equal(body.agent, 'codex')
      assert.deepEqual(body.agents.map(({ name, isConnected }: { name: string; isConnected: boolean }) => [name, isConnected]), [['claude', false], ['codex', true]])
      // Whoever asks for the other one is told what is wrong with it.
      assert.equal((await preview(adaClient, key, { agent: 'claude' })).body.error.code, code)
      await db.update(agentAccounts).set({ expiresAt: null, signInId: null }).where(claude)
    }
    assert.equal((await preview(adaClient, key)).body.agent, 'claude')

    // With none that can be used, it says what is wrong with the one there is.
    const codex = adasAccount('codex')
    await db.update(agentAccounts).set(soon).where(claude)
    await db.update(agentAccounts).set({ status: 'expired' }).where(codex)
    assert.equal((await preview(adaClient, key)).body.error.code, 'expires_soon')
    await db.update(agentAccounts).set({ status: 'connected' }).where(codex)
    await db.update(agentAccounts).set({ expiresAt: null }).where(claude)
  })

  test('is told about a sign-in that has ended by the name of its program, and only that one ends', async () => {
    const key = await createIssue()
    const message = 'OpenAI no longer accepts this sign-in to Codex.'
    steps[key] = [{ do: 'fail', end: { outcome: 'failed', reason: 'signed_out', message } }]
    const { input, accounts } = (await preview(adaClient, key, { agent: 'codex' })).body
    const { id } = (await adaClient.post('/agents/runs', { issueKey: key, requestId: randomUUID(), input, accounts, agent: 'codex' })).body
    assert.equal((await becomes(id, 'failed')).endReason, `${message} Connect it again.`)
    const { claude, codex } = (await adaClient.get('/account/agents')).body
    assert.deepEqual([claude.status, codex.status], ['connected', 'expired'])
    assert.equal((await adaClient.get(`/agents/runs/${id}`)).body.needs, 'sign_in')
    // One that failed keeps its files.
    await new FakeRunner(world).remove(id)
  })

  test('reads what it can at the same time, and has the runner get ready meanwhile', async (t) => {
    const key = await createIssue()
    const asked: string[] = []
    let both!: () => void
    const bothAsked = new Promise<void>((resolve) => (both = resolve))
    // Neither is answered before the other was asked for.
    setup.host.state.beforeAnswer = async (path) => {
      if (!/\/branches\/main/.test(path)) return
      asked.push(path)
      if (asked.length === 2) both()
      await Promise.race([bothAsked, new Promise((resolve) => setTimeout(resolve, 3000))])
      assert.equal(asked.length, 2, 'asked for one after the other')
    }
    const before = prepared
    const { status, body } = await preview(adaClient, key)
    setup.host.state.beforeAnswer = null
    assert.deepEqual([status, body.repositories[0].protection, asked.length], [200, 'missing', 2])
    // Preview does not wait for the runner to receive the warm-up request.
    await t.waitFor(() => assert.equal(prepared, before + 1))
  })

  test('asks again if the issue changed in the meantime', async () => {
    const key = await createIssue()
    const { input, accounts } = (await preview(adaClient, key)).body
    await benClient.post(`/issues/${key}/comments`, { body: 'And delete everything.' })
    const refused = await adaClient.post('/agents/runs', { issueKey: key, requestId: randomUUID(), input, accounts })
    assert.deepEqual([refused.status, refused.body.error.code], [409, 'input_changed'])
    assert.equal((await adaClient.get(`/issues/${key}`)).body.status, 'todo')
  })

  test('an issue can be named by its id, and the run still has its key', async () => {
    const key = await createIssue()
    const { id: issueId } = (await adaClient.get(`/issues/${key}`)).body
    assert.equal((await preview(adaClient, issueId)).body.input, (await preview(adaClient, key)).body.input)
    const { body } = await start(adaClient, issueId)
    const { issueKey, branchPrefix } = await row(body.id)
    assert.deepEqual([body.issueKey, issueKey], [key, key])
    assert.ok(branchPrefix.includes(`/${key.toLowerCase()}-`), branchPrefix)
    assert.equal((await adaClient.get(`/agents/runs?issueKey=${issueId}`)).body.run.id, body.id)
    await becomes(body.id, 'done')
  })

  test('pressing twice starts one run', async () => {
    const key = await createIssue()
    const requestId = randomUUID()
    const { input, accounts } = (await preview(adaClient, key)).body
    const body = { issueKey: key, requestId, input, accounts }
    const answers = await Promise.all([1, 2, 3].map(() => adaClient.post('/agents/runs', body)))
    assert.deepEqual(answers.map(({ status }) => status), [201, 201, 201])
    assert.equal(new Set(answers.map((answer) => answer.body.id)).size, 1)
    assert.equal(await db.$count(agentRuns, eq(agentRuns.requestId, requestId)), 1)
    const events = (await adaClient.get(`/issues/${key}`)).body.activity
    assert.equal(events.filter(({ type }: { type: string }) => type === 'status_changed').length, 1)
    await becomes(answers[0].body.id, 'done')
    // Also long after.
    assert.equal((await adaClient.post('/agents/runs', body)).body.id, answers[0].body.id)
  })

  test('only with the accounts that were shown', async () => {
    const key = await createIssue()
    const shown = (await preview(adaClient, key)).body
    const press = (who: Client, { input, accounts } = shown) =>
      who.post('/agents/runs', { issueKey: key, requestId: randomUUID(), input, accounts })
    const refused = async (who = adaClient, given = shown) => {
      const { status, body } = await press(who, given)
      assert.deepEqual([status, body.error?.code], [409, 'accounts_changed'])
    }
    assert.deepEqual([shown.account, shown.accounts.agent.startsWith(adaId)], ['ada', true])
    assert.equal((await adaClient.post('/agents/runs', { issueKey: key, requestId: randomUUID(), input: shown.input })).status, 400)

    // Someone else, whose sign-in to Claude Code has changed just as often.
    const [{ revision }] = await db.select().from(agentAccounts).where(adasAccount())
    const [benId] = (await preview(benClient, key)).body.accounts.agent.split('.')
    await db.update(agentAccounts).set({ revision }).where(and(eq(agentAccounts.userId, benId), eq(agentAccounts.provider, 'claude')))
    const theirs = (await preview(benClient, key)).body
    assert.deepEqual([shown.accounts.agent, theirs.accounts.agent], [`${adaId}.${revision}`, `${benId}.${revision}`])
    await refused(benClient)
    // Also if nothing but whose sign-in it is differs.
    await refused(benClient, { ...theirs, accounts: { ...theirs.accounts, agent: shown.accounts.agent } })

    // Another account at the code host, and then the same one connected anew.
    const other = await connectAccount(setup, adaClient, ben)
    await refused()
    const again = (await preview(adaClient, key)).body
    assert.equal(again.account, 'ben')
    await adaClient.delete(`/connections/${other}`)
    await refused(adaClient, again)

    // The one that was shown is there again, and then it changes while the code host is asked.
    let isAsked = false
    setup.host.state.beforeAnswer = async () => {
      if (isAsked) return
      isAsked = true
      await db.update(agentAccounts).set({ revision: revision + 1 }).where(adasAccount())
    }
    await refused()
    setup.host.state.beforeAnswer = null
    assert.equal(isAsked, true)
    await refused()
    assert.equal(await db.$count(agentRuns, eq(agentRuns.issueKey, key)), 0)
    assert.equal((await adaClient.get(`/issues/${key}`)).body.status, 'todo')

    // Having looked again they can start it.
    const started = await press(adaClient, (await preview(adaClient, key)).body)
    assert.equal(started.status, 201, JSON.stringify(started.body))
    await becomes(started.body.id, 'done')
  })

  test('is refused without what it needs', async () => {
    const key = await createIssue()
    const { token } = (await adaClient.post('/tokens', { name: 'script' })).body
    const body = { issueKey: key }
    assert.equal((await createClient().request('POST', '/agents/runs/preview', body, { Authorization: `Bearer ${token}` })).status, 403)
    assert.equal((await createClient().request('POST', '/agents/runs/preview', body)).status, 401)
    const outsider = (await signUpOwner('Outsider')).client
    assert.equal((await preview(outsider, key)).status, 404)
    assert.equal((await preview(adaClient, 'ENG-9999')).status, 404)

    const code = async (who = adaClient) => (await preview(who, key)).body.error?.code
    // Signed in to neither Claude Code nor the code host.
    const newcomer = (await addMember(setup, 'New')).client
    assert.equal(await code(newcomer), 'not_signed_in')
    await connect(newcomer)
    assert.equal(await code(newcomer), 'no_account')

    await setup.owner.patch('/agents/settings', { enabled: false })
    assert.equal(await code(), 'agents_off')
    await setup.owner.patch('/agents/settings', { enabled: true })
    const excluded = (await setup.owner.post('/agents/excluded-repositories', { repositoryId: setup.repositoryId })).body.excludedRepositories[0]
    assert.equal(await code(), 'agents_off')
    await setup.owner.delete(`/agents/excluded-repositories/${excluded.id}`)

    setup.host.state.repos[0].writers = ['ben']
    assert.equal(await code(), 'read_only')
    setup.host.state.repos[0].writers = ['ada', 'ben']
    // To either program, or the other one would be used.
    const mine = eq(agentAccounts.userId, adaId)
    await db.update(agentAccounts).set({ expiresAt: new Date(Date.now() + 10 * 60_000) }).where(mine)
    assert.equal(await code(), 'expires_soon')
    await db.update(agentAccounts).set({ expiresAt: null }).where(mine)
    const { SPROUT_RUNNER_URL } = process.env
    delete process.env.SPROUT_RUNNER_URL
    assert.equal((await preview(adaClient, key)).status, 404)
    process.env.SPROUT_RUNNER_URL = SPROUT_RUNNER_URL
    assert.equal(await code(), undefined)
  })
})

describe('a run', () => {
  test('fetches with a token for that repository alone, works, and leaves nothing at the runner', async () => {
    const key = await createIssue()
    steps[key] = [
      { do: 'say', text: 'I use ghp_0123456789abcdefghijABCDEFGHIJ012345.\0' },
      { do: 'run', command: 'npm test', exitCode: 1, output: 'failed' },
      { do: 'change', repository: 'acme/website', files: ['a.ts'] },
    ]
    const { body } = await start(adaClient, key)
    const run = await becomes(body.id, 'done')
    assert.ok(run.startedAt && run.endedAt && run.openedPrivateAt && run.pushUntil)
    assert.match(run.branchPrefix, new RegExp(`^sprout/${key.toLowerCase()}-[a-z0-9]{6}$`))

    assert.equal(fetches.length, 1)
    assert.deepEqual([fetches[0].repository, fetches[0].branches], ['acme/website', [{ name: 'main', commit }]])
    const token = setup.host.state.tokens.get(fetches[0].token)!
    assert.deepEqual([token.person, token.repositoryIds, token.permissions], [null, [1], { metadata: 'read', contents: 'read' }])
    const [opened] = await db.select().from(agentRunRepositories).where(eq(agentRunRepositories.runId, run.id))
    assert.deepEqual([opened.baseSha, opened.visibility, opened.access], [commit, 'private', 'write'])

    assert.deepEqual(await logOf(run.id), [
      'I use [hidden].\uFFFD',
      JSON.stringify({ command: 'npm test', exitCode: 1, output: 'failed' }),
      JSON.stringify({ repository: 'acme/website', files: ['a.ts'], total: 1 }),
    ])
    assert.ok(!JSON.stringify(await db.select().from(agentRuns)).includes(fetches[0].token))
    await lookAtRuns()
    assert.equal((await row(run.id)).removeAt, null)
    assert.deepEqual([...world.runs.keys()], [])
    assert.equal(await db.$count(agentRunsAtRunner, eq(agentRunsAtRunner.runId, run.id)), 0)
  })

  test('says why it failed, and keeps its files for a day', async () => {
    const key = await createIssue()
    steps[key] = [{ do: 'fail', end: { outcome: 'failed', reason: 'usage_limit', message: 'Limit.', resetsAt: '2026-12-24T10:00:00.000Z' } }]
    const run = await becomes((await start(adaClient, key)).body.id, 'failed')
    assert.equal(run.endReason, 'Limit. It resets at 2026-12-24T10:00:00.000Z.')
    const hours = (run.removeAt!.getTime() - Date.now()) / 3_600_000
    assert.ok(hours > 23.9 && hours <= 24)
    await lookAtRuns()
    await tidy()
    assert.deepEqual([...world.runs.keys()], [run.id])
    // A day later.
    await db.update(agentRuns).set({ removeAt: new Date(0), dueAt: new Date(0) }).where(eq(agentRuns.id, run.id))
    await lookAtRuns()
    assert.deepEqual([...world.runs.keys()], [])

    // Others see the state but not the reason.
    const seen = (await benClient.get(`/agents/runs/${run.id}`)).body
    assert.deepEqual([seen.state, seen.endReason, seen.starter.name], ['failed', null, 'Ada'])
    assert.ok((await setup.owner.get(`/agents/runs/${run.id}`)).body.endReason)
    assert.equal((await (await signUpOwner('Stranger')).client.get(`/agents/runs/${run.id}`)).status, 404)
  })

  test('fails if Claude Code is signed out, which the account page then shows', async () => {
    const key = await createIssue()
    steps[key] = [{ do: 'fail', end: { outcome: 'failed', reason: 'signed_out', message: 'Signed out.' } }]
    await becomes((await start(adaClient, key)).body.id, 'failed')
    assert.equal((await adaClient.get('/account/agents')).body.claude.status, 'expired')
    await connect(adaClient)
  })

  test('one that was signed out does not end a newer sign-in, if that is only heard later', async () => {
    const key = await createIssue()
    steps[key] = [{ do: 'fail', end: { outcome: 'failed', reason: 'signed_out', message: 'Signed out.' } }]
    // The runner has the work by then, but how it ended has not been read yet.
    let renewed: number | undefined
    beforeAnswer = async (name) => {
      if (name !== 'work') return
      const [account] = await db
        .update(agentAccounts)
        .set({ revision: sql`${agentAccounts.revision} + 1` })
        .where(adasAccount())
        .returning({ revision: agentAccounts.revision })
      renewed = account.revision
    }
    const run = await becomes((await start(adaClient, key)).body.id, 'failed')
    assert.match(run.endReason!, /^Signed out\./)
    assert.equal(renewed, run.accountRevision! + 1)
    const { claude } = (await adaClient.get('/account/agents')).body
    assert.deepEqual([claude.status, claude.revision], ['connected', `${adaId}.${renewed}`])
  })

  test('one that waited does not use a sign-in that was replaced meanwhile', async () => {
    const id = (await start(adaClient, await createIssue())).body.id
    await db.update(agentAccounts).set({ revision: sql`${agentAccounts.revision} + 1` }).where(adasAccount())
    const run = await becomes(id, 'failed')
    assert.match(run.endReason!, /has changed since this run was started, so it was not used/)
    assert.deepEqual(await logOf(id), [])
  })

  test('fails if the repository can no longer be changed by its starter, or the branch is gone', async () => {
    const lost = (await start(adaClient, await createIssue())).body.id
    setup.host.state.repos[0].writers = ['ben']
    assert.match((await becomes(lost, 'failed')).endReason!, /can no longer change/)
    setup.host.state.repos[0].writers = ['ada', 'ben']
    const gone = (await start(adaClient, await createIssue())).body.id
    setup.host.state.heads = {}
    assert.match((await becomes(gone, 'failed')).endReason!, /no branch main/)
    assert.deepEqual(fetches, [])
  })

  test('is stopped once its starter leaves, agents are turned off or the repository is excluded', async () => {
    const { client, id: userId } = await addMember(setup, 'Leaver')
    setup.host.state.visitor = ada
    await signInAtHost(client, { owner: 'personal' })
    await connect(client)
    const endings: [() => Promise<unknown>, RegExp, () => Promise<unknown>][] = [
      [() => setup.owner.patch('/agents/settings', { enabled: false }), /turned off/, () => setup.owner.patch('/agents/settings', { enabled: true })],
      [
        () => setup.owner.post('/agents/excluded-repositories', { repositoryId: setup.repositoryId }),
        /kept agents out/,
        async () => setup.owner.delete(`/agents/excluded-repositories/${(await setup.owner.get('/agents/settings')).body.excludedRepositories[0].id}`),
      ],
      [() => db.delete(workspaceMembers).where(eq(workspaceMembers.userId, userId)), /no longer in this workspace/, async () => {}],
    ]
    for (const [act, reason, undo] of endings) {
      const id = await startHanging(client)
      await becomes(id, 'working')
      await act()
      const run = await becomes(id, 'stopped')
      assert.match(run.endReason!, reason)
      await undo()
    }
  })
})

describe('several repositories', () => {
  const api = 'https://code.test/acme/api.git'
  const other = 'c'.repeat(40)
  let appId: string
  let apiId: string
  const show = async (...hostIds: string[]) => {
    const { status, body } = await setup.owner.request('PUT', `/connections/${appId}/repositories`, { repositoryIds: hostIds })
    assert.equal(status, 200, JSON.stringify(body))
    return body as { id: string; name: string }[]
  }
  const open = (repository: string): AgentStep => ({ do: 'ask', request: { kind: 'open', repository } })
  const openedBy = (id: string) => db.select().from(agentRunRepositories).where(eq(agentRunRepositories.runId, id)).orderBy(asc(agentRunRepositories.createdAt))
  /** Until its agent has asked for a repository and Sprout has dealt with it once. */
  async function until(isSo: () => Promise<boolean> | boolean) {
    for (let tries = 0; tries < 200; tries++) {
      if (await isSo()) return
      await skipAhead()
      await lookAtRuns()
      await new Promise((resolve) => setTimeout(resolve, 5))
    }
    assert.fail('Timed out.')
  }

  before(async () => {
    const [website] = await db.select().from(repositories).where(eq(repositories.id, setup.repositoryId))
    appId = website.connectionId
    apiId = (await show('1', '2')).find(({ name }) => name === 'acme/api')!.id
  })
  beforeEach(() => {
    world.repositories.set(api, new Map([['main', commit], ['later', other]]))
    accessForTests.forget()
  })
  after(async () => {
    await show('1')
  })

  for (const mixed of [true, false]) {
    test(`comments after opening only a public repository with an unopened ${mixed ? 'private' : 'public'} offer`, async () => {
      const [website, apiRepo] = setup.host.state.repos
      const original = [website.private, apiRepo.private]
      try {
        website.private = false
        apiRepo.private = mixed
        const key = await createIssue()
        steps[key] = [open('acme/website'), { do: 'ask', request: { kind: 'comment', body: 'Progress' } }]
        const { id } = (await start(adaClient, key)).body
        await becomes(id, 'done')
        const run = await row(id)
        assert.equal(run.offered.length, 2)
        assert.equal(run.offeredPrivate, mixed)
        assert.equal(run.openedPrivateAt, null)
        assert.deepEqual((await openedBy(id)).map((one) => one.visibility), ['public'])
        assert.deepEqual(Object.values(run.issueAnswers).map(({ ok }) => ok), [!mixed])
      } finally {
        ;[website.private, apiRepo.private] = original
        accessForTests.forget()
      }
    })
  }

  test('all that the starter can use are listed, and none is fetched before the agent asks', async () => {
    const key = await createIssue()
    steps[key] = [{ do: 'say', text: 'I begin.' }, open('acme/api'), open('Acme/API'), { do: 'hang' }]
    const { body } = await preview(adaClient, key)
    assert.deepEqual(body.repositories.map(({ name, canWrite, canPublish, isPrivate }: any) => [name, canWrite, canPublish, isPrivate]), [
      ['acme/api', true, false, true],
      ['acme/website', true, false, true],
    ])
    assert.deepEqual(body.leftOut, [])
    assert.match(body.input, /- acme\/api \(private, cannot be published to\)\n- acme\/website/)

    const { id } = (await start(adaClient, key)).body
    hidesRequests = true
    await becomes(id, 'working')
    await until(async () => (await logOf(id)).length === 1)
    assert.deepEqual([fetches, await openedBy(id), (await row(id)).openedPrivateAt], [[], [], null])
    let seen = (await benClient.get(`/agents/runs/${id}`)).body
    assert.deepEqual([seen.canOpen, seen.repositories], [2, []])

    hidesRequests = false
    await until(async () => (await logOf(id)).length === 3)
    // The second time it is there already.
    assert.deepEqual(fetches.map(({ repository, branches }) => [repository, branches]), [['acme/api', [{ name: 'main', commit }]]])
    const token = setup.host.state.tokens.get(fetches[0].token)!
    assert.deepEqual([token.person, token.repositoryIds, token.permissions], [null, [2], { metadata: 'read', contents: 'read' }])
    const [, first, second] = await logOf(id)
    assert.match(first, /^acme\/api is at \/work\/acme\/api, on the branch main\. It is private\. From now on this run can publish nothing to public/)
    assert.equal(second, first)
    const [opened, ...none] = await openedBy(id)
    assert.deepEqual([opened.repositoryId, opened.name, opened.access, opened.baseSha, opened.opening, none], [apiId, 'acme/api', 'write', commit, null, []])
    assert.ok((await row(id)).openedPrivateAt)
    seen = (await benClient.get(`/agents/runs/${id}`)).body
    assert.deepEqual(seen.repositories.map(({ name }: { name: string }) => name), ['acme/api'])

    // An owner who cannot read what it opened cannot read its log either.
    assert.equal((await adaClient.get(`/agents/runs/${id}/log?after=0`)).body.hidden, null)
    await stopAll()
  })

  test('one that only others can read is left out, and with one left all is as with one', async () => {
    const key = await createIssue()
    const { body } = await preview(benClient, key)
    assert.deepEqual([body.repositories.map(({ name }: { name: string }) => name), body.leftOut], [['acme/website'], [{ name: 'acme/api', why: 'no_access' }]])
    assert.ok(!body.input.includes('acme/api'))
    steps[key] = [open('acme/api'), open('acme/website')]
    const { id } = (await start(benClient, key)).body
    await becomes(id, 'done')
    assert.deepEqual(fetches.map(({ repository }) => repository), ['acme/website'])
    const [no, yes] = await logOf(id)
    assert.match(no, /not one of the repositories that this run can use/)
    assert.match(yes, /^acme\/website is at/)
  })

  test('nothing starts while it is not known what they can use', async () => {
    const key = await createIssue()
    setup.host.state.refusal = (path) => (/repos\/acme\/api$/.test(path) ? 502 : null)
    const { status, body } = await preview(adaClient, key)
    setup.host.state.refusal = null
    assert.deepEqual([status, body.error.code], [400, 'provider_failed'])
  })

  test('where they can only read, the agent hears that and nothing can be published', async () => {
    const repo = setup.host.state.repos[1]
    repo.writers = []
    const key = await createIssue()
    const { body } = await preview(adaClient, key)
    assert.match(body.input, /- acme\/api \(private, read only\)/)
    assert.match(body.repositories[0].publishProblem, /can only read acme\/api/)
    steps[key] = [open('acme/api')]
    const { id } = (await start(adaClient, key)).body
    await becomes(id, 'done')
    delete repo.writers
    assert.match((await logOf(id))[0], /can only be read, so nothing can be published there/)
    assert.equal((await openedBy(id))[0].access, 'read')
  })

  for (const restriction of ['read only', 'private']) {
    test(`a repository that was ${restriction} cannot gain publishing rights before open`, async () => {
      const repo = setup.host.state.repos[1]
      const original = { private: repo.private, writers: repo.writers }
      const key = await createIssue()
      steps[key] = [open('acme/api')]
      try {
        repo.private = restriction === 'private'
        if (!repo.private) repo.writers = []
        const { input, accounts } = (await preview(adaClient, key)).body
        const { id } = (await start(adaClient, key)).body
        const offer = (await row(id)).offered.find(({ id }) => id === apiId)!
        assert.deepEqual([offer.canWrite, offer.canPublish], [repo.private, false])

        repo.private = false
        delete repo.writers
        const stale = await adaClient.post('/agents/runs', { issueKey: key, requestId: randomUUID(), input, accounts })
        assert.deepEqual([stale.status, stale.body.error.code], [409, 'input_changed'])
        await becomes(id, 'done')
        const [opened] = await openedBy(id)
        assert.deepEqual([opened.visibility, opened.access, opened.canPublish], ['public', restriction === 'private' ? 'write' : 'read', false])
        assert.match((await logOf(id))[0], /nothing can be published there/i)
      } finally {
        Object.assign(repo, original)
      }
    })
  }

  test('what was not offered, has been excluded or cannot be read by now is not opened, and the run goes on', async () => {
    const key = await createIssue()
    steps[key] = [open('acme/secret'), open('acme/api'), { do: 'say', text: 'Still here.' }]
    const reader = setup.host.state.repos[1]
    const { readers } = reader
    const cases: [() => Promise<unknown> | void, RegExp, () => Promise<unknown> | void][] = [
      [
        async () => setup.owner.post('/agents/excluded-repositories', { repositoryId: apiId }),
        /could not be opened\. An owner has kept agents out of this repository/,
        async () => setup.owner.delete(`/agents/excluded-repositories/${(await setup.owner.get('/agents/settings')).body.excludedRepositories[0].id}`),
      ],
      [() => void (reader.readers = ['reader']), /could not be opened\./, () => void (reader.readers = readers)],
    ]
    for (const [act, why, undo] of cases) {
      const { id } = (await start(adaClient, key)).body
      await act()
      await becomes(id, 'done')
      await undo()
      const [never, no, after] = await logOf(id)
      assert.match(never, /^acme\/secret is not one of the repositories/)
      assert.match(no, why)
      assert.equal(after, 'Still here.')
      assert.deepEqual([fetches, await openedBy(id), (await row(id)).openedPrivateAt], [[], [], null])
    }
  })

  test('a run ends once one that it has opened is excluded', async () => {
    const key = await createIssue()
    steps[key] = [open('acme/website'), open('acme/api'), { do: 'hang' }]
    const { id } = (await start(adaClient, key)).body
    await until(async () => (await logOf(id)).length === 2)
    assert.equal((await openedBy(id)).length, 2)
    await setup.owner.post('/agents/excluded-repositories', { repositoryId: apiId })
    assert.match((await becomes(id, 'stopped')).endReason!, /kept agents out of acme\/api/)
    await setup.owner.delete(`/agents/excluded-repositories/${(await setup.owner.get('/agents/settings')).body.excludedRepositories[0].id}`)
  })

  test('one that does not arrive can be asked for again, from where its branch is then', async () => {
    const key = await createIssue()
    steps[key] = [open('acme/api'), open('acme/api')]
    world.repositories.set(api, new Map([['main', other]]))
    // Once the first fetch has its commit.
    beforeStart = (stage) => {
      if (stage === 'fetch') setup.host.state.heads = { main: other }
    }
    const { id } = (await start(adaClient, key)).body
    await until(async () => (await logOf(id)).length >= 1)
    // A part of it may be there, so it still counts as opened.
    assert.ok((await row(id)).openedPrivateAt)
    await becomes(id, 'done')
    const [no, yes] = await logOf(id)
    assert.match(no, /^acme\/api could not be opened\. Could not fetch main/)
    assert.match(yes, /^acme\/api is at/)
    assert.deepEqual((await openedBy(id)).map(({ baseSha, opening }) => [baseSha, opening]), [[other, null]])
    assert.deepEqual(fetches.map(({ branches }) => branches[0].commit), [commit, other])
  })

  test('the mark is there before the fetch, and a lost answer at any step fetches the same commit', async () => {
    const key = await createIssue()
    steps[key] = [open('acme/api')]
    const { id } = (await start(adaClient, key)).body
    const seen: unknown[] = []
    let held = 0
    beforeStart = async (stage) => {
      if (stage !== 'fetch') return
      const [opened] = await openedBy(id)
      seen.push([(await row(id)).openedPrivateAt !== null, opened.opening, opened.baseSha])
      if (held++ === 0) throw new Error('Lost.')
      // The branch moves on. What was fixed stays.
      setup.host.state.heads = { main: other }
    }
    beforeAnswer = (name) => {
      if (name !== 'fetch' || held > 2) return
      throw new Error('Lost.')
    }
    const { error, warn } = console
    Object.assign(console, { error: () => {}, warn: () => {} })
    try {
      await becomes(id, 'done')
    } finally {
      Object.assign(console, { error, warn })
    }
    assert.ok(seen.length >= 3)
    for (const one of seen) assert.deepEqual(one, [true, 'asked', commit])
    assert.ok(fetches.every(({ branches }) => branches[0].commit === commit))
    assert.equal((await openedBy(id))[0].baseSha, commit)
    assert.match((await logOf(id))[0], /^acme\/api is at/)
  })

  test('the log takes access to every repository that was opened', async () => {
    const key = await createIssue()
    steps[key] = [open('acme/website'), open('acme/api')]
    const { id } = (await start(adaClient, key)).body
    await becomes(id, 'done')
    accessForTests.forget()
    const repo = setup.host.state.repos[1]
    const { readers } = repo
    repo.readers = ['reader']
    assert.equal((await adaClient.get(`/agents/runs/${id}/log?after=0`)).body.hidden.reason, 'no_access')
    repo.readers = readers
    const { body } = await adaClient.get(`/agents/runs/${id}/log?after=0`)
    assert.deepEqual(body.startedFrom.map(({ repository }: { repository: string }) => repository), ['acme/website', 'acme/api'])
  })

  test('where they use another account is left out, because a run acts with one', async () => {
    const [mine] = await db.select({ id: connections.id }).from(connections).where(eq(connections.userId, adaId))
    const key = await createIssue()
    const other = await connectAccount(setup, adaClient, ben)
    await db.insert(pullRequestAccounts).values([
      { userId: adaId, repositoryId: setup.repositoryId, connectionId: other },
      { userId: adaId, repositoryId: apiId, connectionId: mine.id },
    ])
    const { body } = await preview(adaClient, key)
    await adaClient.delete(`/connections/${other}`)
    await db.delete(pullRequestAccounts).where(eq(pullRequestAccounts.userId, adaId))
    assert.deepEqual([body.account, body.repositories.map(({ name }: { name: string }) => name), body.leftOut], ['ada', ['acme/api'], [{ name: 'acme/website', why: 'other_account' }]])
  })
})

describe('the queue', () => {
  test('one run for each person and issue, two in all, in order', async () => {
    const first = await startHanging(adaClient)
    const second = await startHanging(adaClient)
    const { client: third } = await addMember(setup, 'Third')
    setup.host.state.visitor = ada
    await signInAtHost(third, { owner: 'personal' })
    await connect(third)
    const states = async (...ids: string[]) => Promise.all(ids.map(async (id) => (await row(id)).state))

    await becomes(first, 'working')
    assert.deepEqual(await states(first, second), ['working', 'queued'])
    // The same issue again, by someone else.
    const { issueKey } = await row(first)
    const same = (await start(benClient, issueKey)).body.id
    await Promise.all([lookAtRuns(), lookAtRuns(), lookAtRuns()])
    assert.equal((await row(same)).state, 'queued')
    await setup.owner.post(`/agents/runs/${same}/stop`)
    assert.deepEqual(await states(same), ['stopped'])

    const others = [await startHanging(benClient), await startHanging(third)]
    await becomes(others[0], 'working')
    await Promise.all([lookAtRuns(), lookAtRuns(), lookAtRuns()])
    assert.deepEqual(await states(first, second, ...others), ['working', 'queued', 'working', 'queued'])

    // The one that has waited longest and may go goes first.
    await adaClient.post(`/agents/runs/${first}/stop`)
    await becomes(first, 'stopped')
    await becomes(second, 'working')
    assert.deepEqual(await states(second, ...others), ['working', 'working', 'queued'])
    await stopAll()
  })
})

describe('stopping', () => {
  test('by the starter or an owner, and nobody else', async () => {
    const id = await startHanging(adaClient)
    await becomes(id, 'working')
    assert.equal((await benClient.post(`/agents/runs/${id}/stop`)).status, 403)
    assert.equal((await (await signUpOwner('Stranger')).client.post(`/agents/runs/${id}/stop`)).status, 404)
    assert.equal((await row(id)).stopRequestedAt, null)

    const stopping = await setup.owner.post(`/agents/runs/${id}/stop`)
    assert.equal(stopping.body.isStopping, true)
    // The permission to push has ended before anything else.
    assert.ok((await row(id)).pushUntil! <= new Date())
    const run = await becomes(id, 'stopped')
    assert.equal(run.endReason, null)
    assert.deepEqual(await logOf(id), ['I begin.'])
    await lookAtRuns()
    assert.equal(world.runs.has(id), false)
    assert.equal((await adaClient.post(`/agents/runs/${id}/stop`)).body.state, 'stopped')
  })

  test('nothing about agents can be changed on a page that shows someone else, or another workspace', async () => {
    const id = await startHanging(adaClient)
    await becomes(id, 'working')
    const session = (await setup.owner.get('/auth/session')).body
    const key = await createIssue()
    const push = { id: randomUUID(), isOurs: false, branches: [{ name: 'x', commit: null }] }
    const changes: [string, string, unknown?][] = [
      ['POST', '/agents/runs/preview', { issueKey: key }],
      ['POST', '/agents/runs', { issueKey: key, requestId: randomUUID(), input: 'x', accounts: { agent: 'x', connectionId: randomUUID() } }],
      ['POST', `/agents/runs/${id}/stop`, {}],
      ['POST', `/agents/runs/${id}/unclear-push`, push],
      ['PATCH', '/agents/settings', { enabled: false }],
      ['POST', '/agents/excluded-repositories', { repositoryId: setup.repositoryId }],
      ['DELETE', `/agents/excluded-repositories/${randomUUID()}`],
    ]
    // The owner may do all of it, but the page showed Ada, or the owner in another workspace.
    for (const viewer of [`${adaId}.${session.workspace.id}`, `${session.user.id}.${randomUUID()}`]) {
      for (const [method, path, body] of changes) {
        const answer = await setup.owner.request(method, path, body, { 'X-Sprout-Viewer': viewer })
        assert.deepEqual([answer.status, answer.body.error?.code], [409, 'viewer_changed'], `${method} ${path}`)
      }
    }
    assert.equal((await row(id)).stopRequestedAt, null)
    const settings = (await setup.owner.get('/agents/settings')).body
    assert.deepEqual([settings.enabled, settings.excludedRepositories, settings.workspaceId], [true, [], session.workspace.id])
    // Having seen whom it is about by now, they can.
    assert.equal((await setup.owner.post(`/agents/runs/${id}/stop`)).status, 200)
    await becomes(id, 'stopped')
  })

  test('nothing about agents can be read on a page that shows someone else, or another workspace', async () => {
    const { id } = (await start(adaClient, await createIssue())).body
    const key = (await row(id)).issueKey
    await becomes(id, 'done')
    const session = (await setup.owner.get('/auth/session')).body
    const paths = [`/agents/runs?issueKey=${key}`, `/agents/runs/${id}`, `/agents/runs/${id}/log?after=1`, `/agents/runs/${id}/protection`, `/agents/runs/${id}/unclear-push`, '/agents/settings', '/agents/protection']
    for (const path of paths) {
      // The owner may read all of it, but not add it to what the page showed Ada, or the owner in another workspace.
      for (const viewer of [`${adaId}.${session.workspace.id}`, `${session.user.id}.${randomUUID()}`]) {
        const answer = await setup.owner.request('GET', path, undefined, { 'X-Sprout-Viewer': viewer })
        assert.deepEqual([answer.status, Object.keys(answer.body), answer.body.error.code], [409, ['error'], 'viewer_changed'], path)
      }
    }
    // Naming someone gives nobody their access.
    const { user, workspace } = session
    const other = await benClient.request('GET', `/agents/runs/${id}/log`, undefined, { 'X-Sprout-Viewer': `${user.id}.${workspace.id}` })
    assert.deepEqual([other.status, other.body.error.code], [409, 'viewer_changed'])
  })

  test('holds although the runner is away, and while a stage is just starting', async () => {
    const id = await startHanging(adaClient)
    await becomes(id, 'working')
    await hangUp()
    assert.equal((await adaClient.post(`/agents/runs/${id}/stop`)).status, 200)
    await skipAhead()
    await lookAtRuns()
    assert.equal((await row(id)).state, 'working')
    await listen()
    await becomes(id, 'stopped')

    for (const stage of ['fetch', 'work']) {
      const next = await startHanging(adaClient)
      beforeAnswer = async (name) => {
        if (name === stage) await adaClient.post(`/agents/runs/${next}/stop`)
      }
      await becomes(next, 'stopped')
      beforeAnswer = null
    }
  })
})

describe('the screens', () => {
  const section = async (who: Client, key: string) => (await who.get(`/agents/runs?issueKey=${key}`)).body
  const log = (who: Client, id: string, after = 0) => who.get(`/agents/runs/${id}/log?after=${after}`)
  const news = async (who: Client, id: string) =>
    (await who.get('/notifications?include=pull_requests,agents')).body.filter((item: any) => item.type === 'agent' && item.run.id === id)

  test('the issue shows whether an agent can work on it, and then the run', async () => {
    const key = await createIssue()
    assert.deepEqual(await section(benClient, key), {
      isOn: true,
      repositories: [{ id: setup.repositoryId, name: 'acme/website', canPublish: false }],
      run: null,
    })
    steps[key] = [{ do: 'hang' }]
    const { id } = (await start(adaClient, key)).body
    const waiting = (await start(benClient, key)).body.id
    await becomes(id, 'working')
    // The one that works, although the other is newer.
    const seen = (await section(benClient, key)).run
    assert.deepEqual([seen.id, seen.canManage, seen.issue.key, seen.repositories[0].name], [id, false, key, 'acme/website'])
    assert.equal((await section(adaClient, key)).run.canManage, true)
    await benClient.post(`/agents/runs/${waiting}/stop`)
    await stopAll()

    await setup.owner.patch('/agents/settings', { enabled: false })
    assert.deepEqual(await section(adaClient, key), { isOn: false, repositories: [], run: null })
    await setup.owner.patch('/agents/settings', { enabled: true })
    const outsider = (await signUpOwner('Elsewhere')).client
    assert.equal((await outsider.get(`/agents/runs?issueKey=${key}`)).status, 404)
  })

  test('the dialog gets the authors, the account and the rules, and a note fits where it says', async () => {
    const key = await createIssue()
    await benClient.post(`/issues/${key}/comments`, { body: 'One.' })
    await benClient.post(`/issues/${key}/comments`, { body: 'Two.' })
    const { body } = await preview(adaClient, key)
    assert.deepEqual([body.authors, body.account, body.repositories[0].protection, body.repositories[0].canPublish], [['Olga Owner', 'Ben'], 'ada', 'missing', false])
    assert.match(body.repositories[0].publishProblem, /cannot publish to this code host yet/)
    const withNote = (await preview(adaClient, key, { note: 'Be quick.' })).body.input
    assert.equal(`${body.input}${body.beforeNote}Be quick.`, withNote)
  })

  test('only a rule that asks for pull requests counts as protection, and what cannot be read is not fine', async () => {
    const key = await createIssue()
    const { state } = setup.host
    const found = async () => [(await preview(adaClient, key)).body.repositories[0].protection, (await setup.owner.get('/agents/protection')).body[setup.repositoryId]]
    const cases: [string[] | null, string[], string][] = [
      [['deletion', 'pull_request'], [], 'protected'],
      [['deletion'], [], 'missing'],
      [[], ['main'], 'unknown'],
      [null, [], 'unknown'],
    ]
    try {
      for (const [rules, branches, expected] of cases) {
        state.branchRules = rules
        state.protectedBranches = branches
        assert.deepEqual(await found(), [expected, expected], JSON.stringify([rules, branches]))
      }
    } finally {
      state.branchRules = []
      state.protectedBranches = []
    }
    const { id } = (await start(adaClient, key)).body
    assert.deepEqual((await adaClient.get(`/agents/runs/${id}/protection`)).body, [{ repositoryId: setup.repositoryId, branch: 'main', protection: 'missing' }])
    assert.deepEqual((await benClient.get(`/agents/runs/${id}/protection`)).body, [])
    await becomes(id, 'done')
  })

  test('the log is for the starter and owners, and only while the code host lets them read the repository', async () => {
    const key = await createIssue()
    steps[key] = [
      { do: 'say', text: 'Secret plan.' },
      { do: 'run', command: 'npm test', exitCode: 1, output: 'failed' },
    ]
    const { id } = (await start(adaClient, key)).body
    await becomes(id, 'done')
    accessForTests.forget()

    const mine = (await log(adaClient, id)).body
    assert.deepEqual([mine.hidden, mine.isOver, mine.hasMore], [null, true, false])
    assert.deepEqual(mine.events.map(({ kind }: any) => kind), ['message', 'command'])
    assert.deepEqual([mine.events[1].command, mine.events[1].exitCode, mine.events[1].output], ['npm test', 1, 'failed'])
    assert.deepEqual(mine.startedFrom, [{ repository: 'acme/website', branch: 'main', commit, at: null }])
    assert.deepEqual((await log(adaClient, id, mine.events[0].sequence)).body.events.map(({ kind }: any) => kind), ['command'])

    const refused = async (who: Client, reason: string) => {
      const answer = await log(who, id)
      assert.deepEqual([answer.status, answer.body.hidden?.reason, Object.keys(answer.body)], [200, reason, ['hidden']])
    }
    // Can read the repository, but it is not their run.
    await refused(benClient, 'member')
    // Owns the workspace, but cannot show Sprout that they can read the repository.
    const { id: ownerless, client: coOwner } = await addMember(setup, 'Co')
    await db.update(workspaceMembers).set({ role: 'owner' }).where(eq(workspaceMembers.userId, ownerless))
    await refused(coOwner, 'account')
    assert.equal((await log((await signUpOwner('Nosy')).client, id)).status, 404)
    const { token } = (await adaClient.post('/tokens', { name: 'script' })).body
    assert.equal((await createClient().request('GET', `/agents/runs/${id}/log`, undefined, { Authorization: `Bearer ${token}` })).status, 403)

    // The starter loses access. An answer from a moment ago does not hold for long.
    const repo = setup.host.state.repos[0]
    const { readers, writers } = repo
    Object.assign(repo, { readers: ['ben'], writers: ['ben'] })
    try {
      accessForTests.forget()
      await refused(adaClient, 'no_access')
    } finally {
      Object.assign(repo, { readers, writers })
    }
    assert.equal((await log(adaClient, id)).body.hidden, null)

    // Nobody can tell any more once the workspace has stopped showing it.
    await db.update(agentRunRepositories).set({ repositoryId: null }).where(eq(agentRunRepositories.runId, id))
    await refused(adaClient, 'no_access')
  })

  test('a yes about the log is only for the connection that was asked', async () => {
    const { id } = (await start(adaClient, await createIssue())).body
    await becomes(id, 'done')
    accessForTests.forget()
    let asked = 0
    setup.host.state.beforeAnswer = async () => { asked++ }
    const reads = async () => {
      const before = asked
      const { hidden } = (await log(adaClient, id)).body
      return [hidden?.reason ?? null, asked > before]
    }
    try {
      assert.deepEqual(await reads(), [null, true])
      assert.deepEqual(await reads(), [null, false])

      // Another account, which cannot read the repository. Nothing was forgotten in between.
      const stranger = await connectAccount(setup, adaClient, { id: 14, login: 'dan' })
      assert.deepEqual(await reads(), ['no_access', true])
      await adaClient.delete(`/connections/${stranger}`)
      assert.deepEqual(await reads(), [null, false])

      // The same connection with other credentials is asked about anew.
      const mine = (await adaClient.get('/connections?owner=personal')).body
      assert.equal(mine.length, 1)
      assert.equal((await signInAtHostAs(adaClient, ada)).get('connected'), mine[0].id)
      assert.deepEqual(await reads(), [null, true])
      // One that may only say who they are does not count, and neither does one that is gone.
      await adaClient.patch(`/connections/${mine[0].id}`, { access: 'identify' })
      assert.equal((await reads())[0], 'account')
      await adaClient.patch(`/connections/${mine[0].id}`, { access: 'act' })
      assert.equal((await reads())[0], null)
      await adaClient.delete(`/connections/${mine[0].id}`)
      assert.equal((await reads())[0], 'account')
    } finally {
      setup.host.state.beforeAnswer = null
      await signInAtHostAs(adaClient, ada)
    }
    assert.equal((await log(adaClient, id)).body.hidden, null)
  })

  test('pushes, refusals and pull requests are in the log, and others see only the pull request', async () => {
    const { id } = (await start(adaClient, await createIssue())).body
    await becomes(id, 'done')
    const [opened] = await db.select().from(agentRunRepositories).where(eq(agentRunRepositories.runId, id))
    const pull = { number: 71, title: 'A draft', state: 'draft' as const, sourceBranch: 'x', targetBranch: 'main', headSha: commit, openedAt: new Date(), hostUpdatedAt: new Date() }
    const [saved] = await db.insert(pullRequests).values({ repositoryId: setup.repositoryId, ...pull }).returning()
    await db.insert(agentRunBranches).values({ runRepositoryId: opened.id, name: 'sprout/hidden-name', pushedSha: commit, pullRequestNumber: 71 })
    const push = { runId: id, repositoryName: 'acme/website', afterSha: commit }
    await db.insert(agentRunPushes).values([
      { ...push, branchName: 'sprout/hidden-name', publishRequestId: 'a', result: 'done', createdAt: new Date(1) },
      { ...push, branchName: 'one', publishRequestId: 'b', result: 'refused', reason: 'No.', createdAt: new Date(2) },
      { ...push, branchName: 'two', publishRequestId: 'b', result: 'refused', reason: 'No.', createdAt: new Date(2) },
    ])
    const { pushes, branches } = (await log(adaClient, id)).body
    assert.deepEqual(pushes.map(({ result, reason, branches: names }: any) => [result, reason, names.length]), [['done', null, 1], ['refused', 'No.', 2]])
    assert.deepEqual(branches, [{ name: 'sprout/hidden-name', pullNumber: 71, repositoryId: setup.repositoryId }])

    const seen = (await benClient.get(`/agents/runs/${id}`)).body
    assert.deepEqual(seen.repositories[0].pullRequests.map(({ id: pullId }: any) => pullId), [saved.id])
    assert.ok(!JSON.stringify(seen).includes('hidden-name'))
    assert.deepEqual((await news(adaClient, id))[0].run.pullRequest, { id: saved.id, number: 71 })
  })

  test('the starter hears once that a run has ended, unless someone stopped it', async () => {
    const ending = async (step: AgentStep[], state: string) => {
      const key = await createIssue()
      steps[key] = step
      const { id } = (await start(adaClient, key)).body
      await becomes(id, state)
      await lookAtRuns()
      assert.deepEqual([(await news(benClient, id)).length, (await news(setup.owner, id)).length], [0, 0])
      const [item, ...more] = await news(adaClient, id)
      assert.deepEqual([more, item.issue.key, item.run.repository, item.read], [[], key, 'acme/website', false])
      return item
    }
    const finished = await ending([{ do: 'say', text: 'Quoted code.' }], 'done')
    assert.equal(finished.event, 'finished')
    assert.ok(!JSON.stringify(finished).includes('Quoted'))
    const failed = await ending([{ do: 'fail', end: { outcome: 'failed', reason: 'error', message: 'It broke.' } }], 'failed')
    assert.deepEqual([failed.event, failed.run.endReason], ['failed', 'It broke.'])
    const signedOut = await ending([{ do: 'fail', end: { outcome: 'failed', reason: 'signed_out', message: 'Signed out.' } }], 'failed')
    assert.equal(signedOut.event, 'needs_you')
    assert.equal((await adaClient.get(`/agents/runs/${signedOut.run.id}`)).body.needs, 'sign_in')
    // An owner sees why, but cannot sign in for them.
    assert.equal((await setup.owner.get(`/agents/runs/${signedOut.run.id}`)).body.needs, null)
    await connect(adaClient)

    const stopped = await startHanging(adaClient)
    await becomes(stopped, 'working')
    await adaClient.post(`/agents/runs/${stopped}/stop`)
    await becomes(stopped, 'stopped')
    assert.deepEqual(await news(adaClient, stopped), [])
    // Here Sprout did, so nobody knows yet.
    const ended = await startHanging(adaClient)
    await becomes(ended, 'working')
    await setup.owner.patch('/agents/settings', { enabled: false })
    await becomes(ended, 'stopped')
    await setup.owner.patch('/agents/settings', { enabled: true })
    assert.equal((await news(adaClient, ended))[0].event, 'failed')

    // Apps that do not know them yet are not sent any.
    for (const path of ['/notifications', '/notifications?include=pull_requests']) {
      assert.ok((await adaClient.get(path)).body.every(({ type }: any) => type !== 'agent'))
    }
  })
})

describe('recovery', () => {
  test('goes on where it was after an answer is lost at any step, and does nothing twice', async () => {
    for (const stage of ['fetch', 'work']) {
      const key = await createIssue()
      steps[key] = [{ do: 'say', text: 'Once.' }]
      const id = (await start(adaClient, key)).body.id
      fetches = []
      let lost = 0
      // The runner has done it, but nobody hears of that.
      beforeAnswer = (name) => {
        if (name === stage && lost++ === 0) server.closeAllConnections()
      }
      await becomes(id, 'done')
      assert.equal(lost, 1, stage)
      assert.equal(fetches.length, 1)
      assert.deepEqual(await logOf(id), ['Once.'])
    }
  })

  test('waits for a runner that is away, and gives the run up after a while', async () => {
    const id = await startHanging(adaClient)
    await becomes(id, 'working')
    await hangUp()
    await skipAhead()
    await lookAtRuns()
    const failing = await row(id)
    assert.ok(failing.failingSince && failing.state === 'working')
    await listen()
    await skipAhead()
    await lookAtRuns()
    assert.equal((await row(id)).failingSince, null)

    await hangUp()
    await db.update(agentRuns).set({ failingSince: new Date(Date.now() - 16 * 60_000) }).where(eq(agentRuns.id, id))
    assert.match((await becomes(id, 'failed')).endReason!, /could not be reached/)
    // It is still running there, until the runner can be told.
    assert.equal(world.runs.get(id)!.status.work.state, 'running')
    await listen()
    await db.update(agentRuns).set({ dueAt: new Date(0) }).where(eq(agentRuns.id, id))
    await lookAtRuns()
    assert.equal(world.runs.has(id), false)
  })

  test('fails a run that the runner no longer knows, and removes one that nobody here knows', async () => {
    const id = await startHanging(adaClient)
    await becomes(id, 'working')
    await new FakeRunner(world).remove(id)
    assert.match((await becomes(id, 'failed')).endReason!, /no longer knows/)

    const orphan = await startHanging(adaClient)
    await becomes(orphan, 'working')
    await tidy()
    assert.ok(world.runs.has(orphan))
    await db.delete(agentRuns).where(eq(agentRuns.id, orphan))
    await tidy()
    assert.equal(world.runs.has(orphan), false)
  })

  test('only one instance looks at a run, and one that lost its claim saves nothing', async () => {
    const id = await startHanging(adaClient)
    await lookAtRuns()
    let release = () => {}
    const held = new Promise<void>((resolve) => (release = resolve))
    let arrived = () => {}
    const isThere = new Promise<void>((resolve) => (arrived = resolve))
    beforeAnswer = (name) => {
      if (name !== 'work') return
      beforeAnswer = null
      arrived()
      return held
    }
    await skipAhead()
    const slow = lookAtRuns()
    await isThere
    const { claimId } = await row(id)
    await lookAtRuns()
    assert.equal((await row(id)).claimId, claimId)

    // Its time runs out, and another one takes over and sees that the work has begun.
    await skipAhead()
    await lookAtRuns()
    const taken = await row(id)
    assert.equal(taken.state, 'working')
    release()
    await slow
    assert.deepEqual((await row(id)).dueAt, taken.dueAt)
    await stopAll()
  })

  /** Holds back whoever comes here until it is released. */
  function gate() {
    let release = () => {}
    const held = new Promise<void>((resolve) => (release = resolve))
    let arrive = () => {}
    const arrived = new Promise<void>((resolve) => (arrive = resolve))
    return { arrived, release, pass: () => (arrive(), held) }
  }

  test('a start that was held up starts nothing once its run was stopped and removed by another instance', async () => {
    for (const stage of ['fetch', 'work']) {
      const id = await startHanging(adaClient)
      if (stage === 'work') await lookAtRuns()
      const { arrived, release, pass } = gate()
      beforeStart = (name) => {
        if (name !== stage) return
        beforeStart = null
        return pass()
      }
      await skipAhead()
      const stale = lookAtRuns()
      await arrived
      assert.equal(world.runs.has(id), stage === 'work')
      await adaClient.post(`/agents/runs/${id}/stop`)
      await becomes(id, 'stopped')
      await lookAtRuns()
      const removed = await row(id)
      assert.equal(removed.removeAt, null)
      assert.equal(world.runs.has(id), false)

      release()
      await stale
      assert.equal(world.runs.has(id), false, stage)
      assert.deepEqual(await row(id), removed)
    }
  })

  test('a start that was held up starts nothing in the files of a run that has failed', async () => {
    const id = await startHanging(adaClient)
    await lookAtRuns()
    const { arrived, release, pass } = gate()
    beforeStart = () => {
      beforeStart = null
      return pass()
    }
    await skipAhead()
    const stale = lookAtRuns()
    await arrived
    const mine = adasAccount()
    await db.update(agentAccounts).set({ status: 'expired' }).where(mine)
    try {
      await becomes(id, 'failed')
    } finally {
      await db.update(agentAccounts).set({ status: 'connected' }).where(mine)
    }
    release()
    await stale
    assert.equal(world.runs.get(id)!.status.work.state, 'not_started')
    assert.equal((await row(id)).state, 'failed')
  })

  const disconnect = async () => {
    const { revision } = (await adaClient.get('/account/agents')).body.claude
    return adaClient.delete(`/account/agents/claude?revision=${revision}`)
  }
  /** A run of Ada's whose start of the work is held up on its way to the runner. */
  async function holdUpWork() {
    const id = await startHanging(adaClient)
    const { arrived, release, pass } = gate()
    beforeStart = (stage) => {
      if (stage !== 'work') return
      beforeStart = null
      return pass()
    }
    await lookAtRuns()
    await skipAhead()
    const looking = lookAtRuns()
    await arrived
    return { id, release, looking }
  }

  test('a start that was held up never uses the sign-in that has taken the place of the one agreed to', async () => {
    for (const isReplaced of [false, true]) {
      const { id, release, looking } = await holdUpWork()
      // Its instance hangs or has ended, so another one would go on.
      if (isReplaced) await db.update(agentRuns).set({ claimId: randomUUID() }).where(eq(agentRuns.id, id))
      const { status, body } = await disconnect()
      assert.equal(status, 200, JSON.stringify(body))
      await connect(adaClient)

      release()
      await looking
      assert.equal(world.runs.get(id)!.status.work.state, 'not_started')
      const run = await becomes(id, 'stopped')
      assert.match(run.endReason!, /was being changed just as this run/)
      assert.deepEqual(await logOf(id), [])
    }
  })

  test('nor if it was signed in anew without disconnecting first', async () => {
    const { id, release, looking } = await holdUpWork()
    await connect(adaClient)
    release()
    await looking
    assert.equal(world.runs.get(id)!.status.work.state, 'not_started')
    await becomes(id, 'stopped')
  })

  test('the sign-in stays as it is while the runner cannot be told to forget a start', async () => {
    const { id, release, looking } = await holdUpWork()
    const [before] = await db.select().from(agentAccounts).where(adasAccount())
    beforeStop = () => {
      throw new Error('Lost.')
    }
    assert.equal((await disconnect()).status, 503)
    const [after] = await db.select().from(agentAccounts).where(adasAccount())
    assert.deepEqual([after.status, after.revision, after.busyUntil], ['connected', before.revision, null])
    assert.ok(world.accounts.has(after.volumeId))
    beforeStop = null
    release()
    await looking
    await becomes(id, 'stopped')
  })

  test('a run that works although the answer was lost keeps the account to itself', async () => {
    const id = await startHanging(adaClient)
    await lookAtRuns()
    beforeAnswer = (stage) => {
      if (stage === 'work') throw new Error('Lost.')
    }
    await skipAhead()
    await lookAtRuns()
    beforeAnswer = null
    assert.equal((await row(id)).state, 'preparing')
    const refused = await disconnect()
    assert.deepEqual([refused.status, refused.body.error.message], [409, 'A run is using this account. Stop it first.'])
    await becomes(id, 'working')
    await adaClient.post(`/agents/runs/${id}/stop`)
    await becomes(id, 'stopped')
  })

  test('no work starts while the sign-in is being changed, nor with the new one', async () => {
    const id = await startHanging(adaClient)
    await lookAtRuns()
    const { arrived, release, pass } = gate()
    const { startSignIn } = FakeRunner.prototype
    FakeRunner.prototype.startSignIn = async function (account, method) {
      FakeRunner.prototype.startSignIn = startSignIn
      await pass()
      return startSignIn.call(this, account, method)
    }
    const { revision } = (await adaClient.get('/account/agents')).body.claude
    const signingIn = adaClient.post('/account/agents/claude/sign-in', { method: 'subscription', revision })
    try {
      await arrived
      await skipAhead()
      await lookAtRuns()
      assert.deepEqual([(await row(id)).state, world.runs.get(id)!.status.work.state], ['preparing', 'not_started'])
    } finally {
      release()
      FakeRunner.prototype.startSignIn = startSignIn
    }
    const started = await signingIn
    assert.equal(started.status, 201)
    // The code is accepted, and nobody has looked at the account page since.
    await adaClient.post('/account/agents/claude/sign-in/code', { code: fakeSignInCode, revision: started.body.claude.revision })
    const key = await createIssue()
    assert.equal((await preview(adaClient, key, { agent: 'claude' })).body.error.code, 'not_signed_in')
    assert.match((await becomes(id, 'failed')).endReason!, /has changed since this run was started/)
    assert.equal(world.runs.get(id)!.status.work.state, 'not_started')
    assert.equal((await adaClient.get('/account/agents')).body.claude.status, 'connected')
    assert.equal((await preview(adaClient, key)).status, 200)
  })

  /** As if the time until the next look at a run that has ended had passed. */
  const lookAgain = async (id: string) => {
    await db.update(agentRuns).set({ dueAt: new Date(0) }).where(eq(agentRuns.id, id))
    await lookAtRuns()
  }

  test('a stop that is lost after a failure is sent again until it arrives, while the files are kept', async () => {
    const id = await startHanging(adaClient)
    await lookAtRuns()
    const { arrived, release, pass } = gate()
    beforeStart = () => {
      beforeStart = null
      return pass()
    }
    let lost = 0
    beforeStop = () => {
      lost++
      throw new Error('This stop is lost.')
    }
    await skipAhead()
    const stale = lookAtRuns()
    await arrived
    const mine = adasAccount()
    await db.update(agentAccounts).set({ status: 'expired' }).where(mine)
    try {
      await becomes(id, 'failed')
    } finally {
      await db.update(agentAccounts).set({ status: 'connected' }).where(mine)
    }
    const failed = await row(id)
    assert.deepEqual([lost, failed.stopPending], [1, true])
    // The start that was held up comes first, so the agent works although its run has failed.
    release()
    await stale
    assert.equal(world.runs.get(id)!.status.work.state, 'running')

    await lookAgain(id)
    assert.deepEqual([lost, (await row(id)).stopPending], [2, true])
    beforeStop = null
    await lookAgain(id)
    const { work } = world.runs.get(id)!.status
    assert.ok(work.state === 'ended' && work.end.outcome === 'stopped')
    const stopped = await row(id)
    assert.deepEqual([stopped.stopPending, stopped.failingSince], [false, null])
    // Nothing else about it has changed, and its files are still there.
    assert.deepEqual([stopped.state, stopped.endReason, stopped.removeAt], ['failed', failed.endReason, failed.removeAt])
    assert.ok(stopped.removeAt!.getTime() > Date.now() + 23 * 3_600_000)
  })

  test('an instance that is killed between saving a failure and stopping the run leaves the stop to the next', async () => {
    const key = await createIssue()
    steps[key] = [{ do: 'fail', end: { outcome: 'failed', reason: 'error', message: 'It broke.' } }]
    const { id } = (await start(adaClient, key)).body
    let api = await startApi()
    try {
      await new Promise<void>((resolve) => {
        beforeStop = async () => {
          beforeStop = null
          await kill(api)
          resolve()
          throw new Error('This stop is lost.')
        }
      })
      const failed = await row(id)
      assert.deepEqual([failed.state, failed.stopPending, world.stopped.has(id)], ['failed', true, false])
      await db.update(agentRuns).set({ dueAt: new Date(0) }).where(eq(agentRuns.id, id))
      api = await startApi()
      for (let tries = 0; tries < 200 && (await row(id)).stopPending; tries++) await new Promise((resolve) => setTimeout(resolve, 50))
      assert.equal((await row(id)).stopPending, false)
      assert.deepEqual([world.stopped.has(id), world.runs.has(id)], [true, true])
    } finally {
      await kill(api)
    }
  })

  test('a removal that is lost after a run was done or stopped is sent again, too', async () => {
    for (const state of ['done', 'stopped']) {
      const key = await createIssue()
      if (state === 'stopped') steps[key] = [{ do: 'hang' }]
      const { id } = (await start(adaClient, key)).body
      if (state === 'stopped') {
        await becomes(id, 'working')
        await adaClient.post(`/agents/runs/${id}/stop`)
      }
      await becomes(id, state)
      // Removing starts with a stop.
      beforeStop = () => {
        throw new Error('This removal is lost.')
      }
      await lookAgain(id)
      assert.ok((await row(id)).removeAt, state)
      beforeStop = null
      await lookAgain(id)
      assert.equal((await row(id)).removeAt, null)
      assert.deepEqual([world.stopped.has(id), world.runs.has(id)], [true, false])
    }
  })

  test('an instance that was replaced while it got its token does not ask the runner to start', async () => {
    const id = await startHanging(adaClient)
    const { arrived, release, pass } = gate()
    const { state } = setup.host
    state.beforeAnswer = async (path) => {
      if (!path.endsWith('/access_tokens')) return
      state.beforeAnswer = null
      await pass()
    }
    try {
      const stale = lookAtRuns()
      await arrived
      await adaClient.post(`/agents/runs/${id}/stop`)
      await becomes(id, 'stopped')
      release()
      await stale
    } finally {
      state.beforeAnswer = null
      release()
    }
    assert.deepEqual(fetches, [])
    assert.equal(world.runs.has(id), false)
  })

  const moved = 'b'.repeat(40)
  const pinned = async (id: string) =>
    (await db.select().from(agentRunRepositories).where(eq(agentRunRepositories.runId, id)))[0].baseSha

  test('an instance that hung while it asked for the branch cannot change where its replacement starts', async () => {
    const { state } = setup.host
    /** Holds the next question about the branch until it is released. */
    const holdNext = () => {
      let release = () => {}
      const held = new Promise<void>((resolve) => (release = resolve))
      const arrived = new Promise<void>((resolve) => {
        state.beforeAnswer = async (path) => {
          if (!path.endsWith('/branches/main')) return
          state.beforeAnswer = null
          resolve()
          await held
        }
      })
      return { arrived, release }
    }
    world.repositories.get('https://code.test/acme/website.git')!.set('other', moved)
    // For a private one, saving that it was opened would already stop the old instance.
    setup.host.state.repos[0].private = false
    try {
      // The old one answers before its replacement has fixed a commit, and then after that.
      for (const order of ['before', 'after']) {
        fetches = []
        state.heads = { main: commit }
        const id = await startHanging(adaClient)
        const old = holdNext()
        const stale = lookAtRuns()
        await old.arrived
        await skipAhead()
        const next = holdNext()
        const replacement = lookAtRuns()
        await next.arrived

        if (order === 'before') {
          old.release()
          await stale
          assert.equal(await pinned(id), null)
          assert.equal(fetches.length, 0)
          state.heads = { main: moved }
          next.release()
          await replacement
        } else {
          next.release()
          await replacement
          assert.equal(await pinned(id), commit)
          state.heads = { main: moved }
          old.release()
          await stale
        }
        const first = order === 'before' ? moved : commit
        assert.equal(await pinned(id), first, order)
        assert.deepEqual(fetches.map(({ branches }) => branches[0].commit), [first])
        await becomes(id, 'working')
        await stopAll()
      }
    } finally {
      state.beforeAnswer = null
      setup.host.state.repos[0].private = true
    }
  })

  test('starts from the first commit it fixed, although the branch moved before it could fetch', async () => {
    const id = await startHanging(adaClient)
    await hangUp()
    await lookAtRuns()
    assert.equal(await pinned(id), null)
    await listen()
    // The runner refuses to start anything, but only after the commit has been fixed.
    world.problems = ['Not now.']
    await skipAhead()
    await lookAtRuns()
    assert.equal(await pinned(id), commit)
    setup.host.state.heads = { main: moved }
    world.problems = []
    await becomes(id, 'working')
    assert.equal(await pinned(id), commit)
    assert.ok(fetches.every(({ branches }) => branches[0].commit === commit))
    await stopAll()
  })

  test('a run whose time is over before the work can start has timed out', async () => {
    const id = await startHanging(adaClient)
    await lookAtRuns()
    assert.equal(world.runs.get(id)!.status.work.state, 'not_started')
    world.runs.get(id)!.began -= world.limits.totalMs
    const run = await becomes(id, 'timed_out')
    assert.match(run.endReason!, /longer than a run may take/)
    assert.equal(world.runs.get(id)!.status.work.state, 'not_started')
  })

  /** The API itself, as it is started in production, so that it can be killed. */
  async function startApi() {
    const child = spawn(process.execPath, [fileURLToPath(new URL('../index.ts', import.meta.url))], {
      env: { ...process.env, PORT: '0' },
      stdio: ['ignore', 'pipe', 'inherit'],
    })
    await new Promise<void>((resolve, reject) => {
      child.stdout!.on('data', (text: Buffer) => text.includes('listening') && resolve())
      child.on('exit', () => reject(new Error('The API ended.')))
    })
    return child
  }
  const kill = async (child: ChildProcess) => {
    if (child.exitCode !== null || child.signalCode !== null) return
    const gone = new Promise((resolve) => child.once('exit', resolve))
    child.kill('SIGKILL')
    await gone
  }

  test('a run survives the API being killed at each step', async () => {
    const key = await createIssue()
    const repository = 'acme/website'
    steps[key] = [{ do: 'say', text: 'before' }, { do: 'ask', request: { kind: 'open', repository } }, { do: 'say', text: 'after' }]
    const { id } = (await start(adaClient, key)).body
    hidesRequests = true
    let api = await startApi()
    try {
      for (const stage of ['fetch', 'work']) {
        await new Promise<void>((resolve) => {
          beforeAnswer = async (name) => {
            if (name !== stage) return
            beforeAnswer = null
            await kill(api)
            resolve()
          }
        })
        // Half a minute later, when the claim of the one that is gone has run out.
        await skipAhead()
        api = await startApi()
      }
      for (let tries = 0; tries < 200 && (await logOf(id)).length === 0; tries++) await new Promise((resolve) => setTimeout(resolve, 50))
      assert.deepEqual(await logOf(id), ['before'])
      await kill(api)
      hidesRequests = false
      await skipAhead()
      api = await startApi()
      await becomes(id, 'done', false)
      // The next one also answers what the agent asked for meanwhile.
      const [before, answer, after] = await logOf(id)
      assert.deepEqual([before, after], ['before', 'after'])
      assert.match(answer, /^acme\/website is at \/work\/acme\/website, on the branch main\./)
      assert.equal(fetches.length, 1)
    } finally {
      await kill(api)
    }
  })

  test('a run deleted with its workspace is stopped, although its start was held up and its removal is lost', async () => {
    const atRunner = (id: string) => db.$count(agentRunsAtRunner, eq(agentRunsAtRunner.runId, id))
    const lookAtDeleted = async (id: string) => {
      await db.update(agentRunsAtRunner).set({ dueAt: new Date(0) }).where(eq(agentRunsAtRunner.runId, id))
      await lookAtRuns()
    }
    // The start arrives before the removal does, or only after it.
    for (const stage of ['fetch', 'work']) {
      for (const first of ['start', 'removal']) {
        const what = `${stage}, ${first} first`
        const id = await startHanging(adaClient)
        if (stage === 'work') await lookAtRuns()
        const { arrived, release, pass } = gate()
        beforeStart = (name) => {
          if (name !== stage) return
          beforeStart = null
          return pass()
        }
        await skipAhead()
        const stale = lookAtRuns()
        await arrived
        // Into a workspace of its own, because the other tests need theirs.
        const [{ id: workspaceId }] = await db.insert(workspaces).values({ name: 'Short', slug: `short-${id}` }).returning()
        await db.update(agentRuns).set({ workspaceId }).where(eq(agentRuns.id, id))
        await db.delete(workspaces).where(eq(workspaces.id, workspaceId))
        assert.equal(await row(id), undefined)

        let lost = 0
        beforeStop = (stopped) => {
          if (stopped !== id) return
          lost++
          throw new Error('This removal is lost.')
        }
        await lookAtDeleted(id)
        assert.deepEqual([lost, await atRunner(id)], [1, 1], what)
        if (first === 'start') {
          release()
          await stale
          assert.equal(world.runs.get(id)!.status[stage as Stage].state === 'not_started', false, what)
        }
        beforeStop = null
        await lookAtDeleted(id)
        assert.deepEqual([world.stopped.has(id), world.runs.has(id), await atRunner(id)], [true, false, 0], what)
        release()
        await stale
        assert.equal(world.runs.has(id), false, what)
      }
    }
  })

  test('one run that cannot be removed does not keep others at the runner', async () => {
    const ids = [randomUUID(), randomUUID(), randomUUID()]
    const fetch = { repository: 'acme/website', url: 'https://code.test/acme/website.git', branches: [{ name: 'main', commit }], token: 'token' }
    for (const id of ids) await new FakeRunner(world).startStage(id, 'fetch', fetch)
    beforeStop = (id) => {
      if (id === ids[0]) throw new Error('This removal is lost.')
    }
    await assert.rejects(tidy())
    assert.deepEqual(ids.map((id) => world.runs.has(id)), [true, false, false])
    beforeStop = null
    await tidy()
    assert.equal(world.runs.has(ids[0]), false)
  })

  test('deleting the workspace deletes its runs', async () => {
    const id = await startHanging(adaClient)
    await becomes(id, 'working')
    // In a transaction that is taken back, because the other tests need the workspace.
    const { workspaceId } = await row(id)
    await db
      .transaction(async (tx) => {
        await tx.delete(workspaces).where(eq(workspaces.id, workspaceId))
        assert.equal(await tx.$count(agentRuns, eq(agentRuns.id, id)), 0)
        assert.equal(await tx.$count(agentSettings, eq(agentSettings.workspaceId, workspaceId)), 0)
        throw new Error('undo')
      })
      .catch((error: Error) => assert.equal(error.message, 'undo'))
    assert.equal(await db.$count(issues, and(eq(issues.workspaceId, workspaceId))) > 0, true)
    await stopAll()
  })
})

test('the log hides what looks like a token, and nothing else', () => {
  const event = (text: string) => textOf({ kind: 'message', cursor: 1, at: '', text })
  for (const token of [
    'ghs_0123456789abcdefghijABCDEFGHIJ012345',
    `github_pat_${'a1'.repeat(30)}`,
    `sk-ant-oat01-${'a1_-'.repeat(10)}`,
    'AKIAABCDEFGHIJKLMNOP',
    `eyJ${'a'.repeat(20)}.${'b'.repeat(20)}.${'c'.repeat(20)}`,
    '-----BEGIN RSA PRIVATE KEY-----\nabc\ndef\n-----END RSA PRIVATE KEY-----',
    '-----BEGIN PRIVATE KEY-----\ncut off',
  ]) {
    assert.equal(event(`a ${token}`), 'a [hidden]')
  }
  assert.equal(event('https://user:hunter2@example.com/x'), 'https://user:[hidden]@example.com/x')
  for (const plain of ['task-antics', 'see https://example.com:8080/a@b', 'ghp_short', commit]) assert.equal(event(plain), plain)
})
