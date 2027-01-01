/** Signing in to Claude Code from the account page, against the runner's server with its in-memory stand-in. */
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { after, before, beforeEach, test } from 'node:test'
import { eq } from 'drizzle-orm'
import { FakeRunner, FakeWorld, fakeSignInCode } from '../../../runner/src/fake.ts'
import { createRunnerServer } from '../../../runner/src/server.ts'
import { type Client, closeDatabase, createClient, signUpOwner } from './helpers.ts'

const { db } = await import('../db/client.ts')
const { agentAccounts } = await import('../db/schema.ts')
const { limitsForTests } = await import('../rate-limit.ts')

const secret = 'runner-secret-for-tests-0123456789'
let world: FakeWorld
let server: ReturnType<typeof createRunnerServer>
let person: Client
let userId: string

/** Everything the API and the runner's server write to the log. */
const logged: string[] = []
const { error, log } = console

before(async () => {
  for (const name of ['error', 'log', 'warn', 'info'] as const) console[name] = (...values) => void logged.push(values.map(String).join(' '))
  world = new FakeWorld()
  server = createRunnerServer(new FakeRunner(world), secret)
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
})
beforeEach(async () => {
  process.env.SPROUT_RUNNER_URL = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  process.env.SPROUT_RUNNER_SECRET = secret
  world.problems = []
  limitsForTests.clear()
  const { client, session } = await signUpOwner()
  person = client
  userId = session.user.id
})
after(async () => {
  Object.assign(console, { error, log })
  server.closeAllConnections()
  server.close()
  await closeDatabase()
})

const page = async (client = person) => (await client.get('/account/agents')).body
const stored = async () => (await db.select().from(agentAccounts).where(eq(agentAccounts.userId, userId)))[0]
/** What the page asks for while it shows this revision, by default the latest one. */
const latest = async () => `${userId}.${(await stored())?.revision ?? 0}`
const start = async (method = 'subscription', revision?: string) =>
  person.post('/account/agents/claude/sign-in', { method, revision: revision ?? (await latest()) })
const enter = async (code: string, revision?: string, client = person) =>
  client.post('/account/agents/claude/sign-in/code', { code, revision: revision ?? (await latest()) })
const cancel = async (revision?: string) =>
  person.post('/account/agents/claude/sign-in/cancel', { revision: revision ?? (await latest()) })
const dismiss = async (revision?: string) => person.delete(`/account/agents/claude/sign-in?revision=${revision ?? (await latest())}`)
const remove = async (revision?: string) => person.delete(`/account/agents/claude?revision=${revision ?? (await latest())}`)
/** What the page shows, without the revision. */
const shownBy = ({ claude: { revision, ...shown } }: { claude: { revision: string } }) => {
  assert.match(revision, /^[\da-f-]{36}\.\d+$/)
  return shown
}
const disconnected = { status: 'disconnected', kind: null, expiresAt: null, signIn: null }
const connected = { ...disconnected, status: 'connected', kind: 'fake' }

test('is absent until a runner is set up', async () => {
  delete process.env.SPROUT_RUNNER_URL
  assert.deepEqual(await page(), { installed: false, claude: null, codex: null })
  assert.equal((await start()).status, 404)
  process.env.SPROUT_RUNNER_URL = ''
  assert.equal((await page()).installed, false)
})

test('signs in with the code, and keeps neither the code nor what was printed', async () => {
  assert.deepEqual(await page(), { installed: true, claude: { revision: `${userId}.0`, ...disconnected }, codex: { revision: `${userId}.codex.0`, ...disconnected } })
  const started = await start()
  assert.equal(started.status, 201)
  assert.equal(started.body.claude.signIn.state, 'waiting')
  assert.match(started.body.claude.signIn.output, /https:\/\//)

  // The page can be closed and opened again meanwhile.
  assert.equal((await page()).claude.signIn.state, 'waiting')
  const entered = await enter(` ${fakeSignInCode}\n`)
  assert.deepEqual([entered.status, entered.body], [204, null])
  assert.deepEqual(shownBy(await page()), connected)

  const row = JSON.stringify(await stored())
  assert.ok(!row.includes(fakeSignInCode) && !row.includes('https://'))
  assert.equal((await stored()).signInId, null)
  assert.equal((await enter(fakeSignInCode)).status, 409)
})

test('a wrong code connects nothing, is not repeated anywhere, and can be followed by another attempt', async () => {
  await start('console')
  const wrong = `wrong-${randomUUID()}`
  assert.equal((await enter(wrong)).status, 204)
  const { signIn, status } = (await page()).claude
  assert.deepEqual([signIn.state, status], ['failed', 'disconnected'])
  // Still there after a reload, until the person clears it away or tries again.
  assert.equal((await page()).claude.signIn.state, 'failed')

  for (const bad of ['', '   ', `${wrong}\nsecond-line`, `${wrong}${'x'.repeat(5000)}`]) {
    const refused = await enter(bad)
    assert.equal(refused.status, 400)
    assert.ok(!JSON.stringify(refused.body).includes(wrong))
  }
  const malformed = await person.request('POST', '/account/agents/claude/sign-in/code', undefined, { 'Content-Type': 'application/json' })
  assert.equal(malformed.status, 400)
  assert.ok(![signIn.output, JSON.stringify(await stored()), ...logged].some((text) => text.includes(wrong)))

  assert.equal((await start()).status, 201)
  await enter(fakeSignInCode)
  assert.equal((await page()).claude.status, 'connected')
})

test('one attempt at a time, which can be cancelled', async () => {
  await start()
  assert.equal((await start()).status, 409)
  assert.equal((await start('bedrock')).status, 400)
  const cancelled = await cancel()
  assert.deepEqual([cancelled.body.claude.status, cancelled.body.claude.signIn.state], ['disconnected', 'cancelled'])
  // Shown until it is cleared away.
  assert.equal((await page()).claude.signIn.state, 'cancelled')
  assert.deepEqual(shownBy((await dismiss()).body), disconnected)
  assert.equal((await start()).status, 201)
})

test('a sign-in that finished while nobody looked still counts, also when it is cancelled late', async () => {
  await start()
  await enter(fakeSignInCode)
  assert.equal((await cancel()).body.claude.status, 'connected')
})

test('a sign-in that was saved before the attempt was cancelled is shown, and can be removed', async () => {
  await start()
  const { volumeId } = await stored()
  world.accounts.set(volumeId, { kind: 'fake', expiresAt: null })
  assert.deepEqual(shownBy((await cancel()).body), connected)
  await remove()
  assert.ok(!world.accounts.has(volumeId))
})

test('an attempt that may have left a sign-in behind stays until that is known or it is removed', async () => {
  for (const end of ['check', 'remove', 'lost'] as const) {
    await start()
    await enter(fakeSignInCode)
    const { volumeId } = await stored()
    world.accountsUnreadable = true
    try {
      if (end === 'lost') world.signIns.clear()
      assert.equal((await page()).claude.signIn.state, 'unknown')
      // It cannot be cleared away like one that failed.
      assert.equal((await dismiss()).body.claude.signIn.state, 'unknown')
      if (end === 'remove') {
        assert.equal((await remove()).status, 200)
        assert.ok(!world.accounts.has(volumeId))
        assert.deepEqual(shownBy(await page()), disconnected)
      }
    } finally {
      world.accountsUnreadable = false
    }
    if (end !== 'remove') assert.deepEqual(shownBy(await page()), connected)
    await remove()
  }
})

/** Leaves a page open that shows an attempt which failed, or of which nobody knows how it ended. */
async function openStalePage(state: 'failed' | 'unknown') {
  await start()
  await enter(state === 'failed' ? 'wrong' : fakeSignInCode)
  world.accountsUnreadable = state === 'unknown'
  const { signIn, revision } = (await page()).claude
  world.accountsUnreadable = false
  assert.equal(signIn.state, state)
  // Nothing is left of it when the other page connects.
  if (state === 'unknown') await remove(revision)
  return revision as string
}

test('a page that is out of date does not delete a newer sign-in', async () => {
  for (const state of ['failed', 'unknown'] as const) {
    const stale = await openStalePage(state)
    await start()
    // Neither while the newer attempt is under way, nor once it has connected the account.
    assert.equal((await remove(stale)).status, 409)
    assert.equal((await page()).claude.signIn.state, 'waiting')
    await enter(fakeSignInCode)
    assert.equal((await page()).claude.status, 'connected')
    const refused = await remove(stale)
    assert.equal(refused.status, 409)
    assert.match(refused.body.error.message, /nothing was done/)
    assert.equal((await dismiss(stale)).status, 409)

    const { volumeId, busyUntil } = await stored()
    assert.ok(world.accounts.has(volumeId))
    assert.equal(busyUntil, null)
    assert.equal((await page()).claude.status, 'connected')
    assert.equal((await remove()).status, 200)
  }
})

test('a page that is out of date does not cancel or clear away a newer attempt', async () => {
  const stale = await openStalePage('failed')
  const { signIn, revision } = (await start()).body.claude
  const { id } = signIn
  assert.equal((await dismiss(stale)).status, 409)
  assert.equal((await cancel(stale)).status, 409)
  assert.deepEqual([(await page()).claude.signIn.id, (await page()).claude.signIn.state], [id, 'waiting'])
  // Nor does a page that showed no attempt at all.
  assert.equal((await remove(`${userId}.0`)).status, 409)
  assert.equal((await page()).claude.signIn.state, 'waiting')

  await enter('wrong')
  assert.equal((await dismiss(stale)).status, 409)
  assert.deepEqual([(await page()).claude.signIn.id, (await page()).claude.signIn.state], [id, 'failed'])
  assert.deepEqual(shownBy((await dismiss(revision)).body), disconnected)
})

test('cancelling never clears away an attempt that has ended, and clearing away never cancels one', async () => {
  for (const end of ['cancelled', 'failed'] as const) {
    // Two tabs show the same attempt, which then ends without the second one knowing.
    const { revision } = (await start()).body.claude
    const early = await dismiss(revision)
    assert.equal(early.status, 409)
    assert.match(early.body.error.message, /under way/)
    assert.equal((await page()).claude.signIn.state, 'waiting')
    if (end === 'cancelled') assert.equal((await cancel(revision)).status, 200)
    else await enter('wrong', revision)
    const before = (await page()).claude
    assert.equal(before.signIn.state, end)

    const refused = await cancel(revision)
    assert.equal(refused.status, 409)
    assert.match(refused.body.error.message, /nothing was done/)
    assert.deepEqual((await page()).claude, before)
    // Once the tab shows how it ended, it can be cleared away.
    assert.deepEqual(shownBy((await dismiss(before.revision)).body), disconnected)
  }
})

const connect = async () => {
  await start()
  await enter(fakeSignInCode)
  const { claude } = await page()
  assert.equal(claude.status, 'connected')
  return claude.revision as string
}

test('a disconnect that waited for confirmation does not delete an account connected meanwhile', async () => {
  // One tab shows the first account and asks whether to disconnect it.
  const confirming = await connect()
  // Another disconnects that one and connects a second. Neither tab shows an attempt.
  assert.equal((await remove()).status, 200)
  const second = await connect()
  const before = await stored()
  assert.equal(before.signInId, null)

  const refused = await remove(confirming)
  assert.equal(refused.status, 409)
  assert.match(refused.body.error.message, /nothing was done/)
  assert.ok(world.accounts.has(before.volumeId))
  assert.deepEqual(await stored(), before)
  assert.deepEqual(shownBy(await page()), connected)
  // Once it shows the second account, it can.
  assert.equal((await remove(second)).status, 200)
  assert.ok(!world.accounts.has(before.volumeId))
})

test('nothing that is asked for on a page that is out of date is done', async () => {
  const actions = {
    start: (revision: string) => start('console', revision),
    'send code': (revision: string) => enter(fakeSignInCode, revision),
    cancel,
    dismiss,
    'disconnect or delete data': remove,
  }
  /** Every kind of page that another tab can leave behind, as the revision that it shows. */
  const stale: Record<string, string> = { 'never connected': `${userId}.0` }
  stale.waiting = (await start()).body.claude.revision
  await enter('wrong')
  await dismiss()
  stale['cleared away'] = (await page()).claude.revision
  await start()
  await enter('wrong')
  stale.failed = (await page()).claude.revision
  await start()
  await enter(fakeSignInCode)
  world.accountsUnreadable = true
  stale.unknown = (await page()).claude.revision
  world.accountsUnreadable = false
  stale.connected = (await page()).claude.revision
  await remove()
  stale.disconnected = (await page()).claude.revision
  assert.equal(new Set(Object.values(stale)).size, Object.keys(stale).length)

  /** All that an action could change. */
  const everything = async () => {
    const account = await stored()
    const signIns = [...world.signIns].filter(([, { account: volume }]) => volume === account.volumeId)
    return structuredClone({ account, signIns: signIns.map(([id, { status }]) => [id, status]), saved: world.accounts.get(account.volumeId) })
  }
  const refuseAll = async (now: string) => {
    const before = await everything()
    for (const [shown, revision] of Object.entries(stale)) {
      for (const [name, act] of Object.entries(actions)) {
        limitsForTests.clear()
        assert.equal((await act(revision)).status, 409, `${name} on a page that shows ${shown}, now ${now}`)
        assert.deepEqual(await everything(), before, `${name} on a page that shows ${shown}, now ${now}`)
      }
    }
  }
  await start()
  await refuseAll('waiting')
  await enter('wrong')
  await refuseAll('failed')
  await start()
  await enter(fakeSignInCode)
  await page()
  await refuseAll('connected')
})

test('whatever changes the account has to say what the page showed', async () => {
  await connect()
  const before = await stored()
  for (const [method, path, body] of [
    ['POST', '/sign-in', { method: 'subscription' }],
    ['POST', '/sign-in/code', { code: fakeSignInCode }],
    ['POST', '/sign-in/cancel', {}],
    ['POST', '/sign-in/cancel', { revision: before.revision }],
    ['DELETE', '/sign-in', undefined],
    ['DELETE', '', undefined],
    ['DELETE', '/sign-in?revision=', undefined],
    ['DELETE', '?revision=', undefined],
    // Without whose account it is.
    ['DELETE', `?revision=${before.revision}`, undefined],
    ['DELETE', `?revision=${userId}.-1`, undefined],
    ['DELETE', '?revision=x', undefined],
  ] as const) {
    assert.equal((await person.request(method, `/account/agents/claude${path}`, body)).status, 400, `${method} ${path}`)
  }
  assert.deepEqual(await stored(), before)
})

test('of two tabs that ask for the same thing at once, only one gets it', async () => {
  const statuses = async (act: () => Promise<{ status: number }>) => (await Promise.all([act(), act()])).map(({ status }) => status).sort()
  assert.deepEqual(await statuses(() => start('subscription', `${userId}.0`)), [201, 409])
  await enter(fakeSignInCode)
  const { revision } = (await page()).claude
  assert.deepEqual(await statuses(() => remove(revision)), [200, 409])
  assert.deepEqual(shownBy(await page()), disconnected)
})

test('a page never gets a newer revision than what it shows', async () => {
  await start()
  await enter(fakeSignInCode)
  // One tab learns that the attempt succeeded, but only gets on once another has started the next one.
  let hasAsked = () => {}
  let goOn = () => {}
  const asked = new Promise<void>((resolve) => (hasAsked = resolve))
  const later = new Promise<void>((resolve) => (goOn = resolve))
  const { signIn } = FakeRunner.prototype
  FakeRunner.prototype.signIn = async function (id) {
    FakeRunner.prototype.signIn = signIn
    const status = await signIn.call(this, id)
    hasAsked()
    await later
    return status
  }
  try {
    const slow = page()
    await asked
    await page()
    await remove()
    const next = (await start()).body.claude
    goOn()
    assert.deepEqual((await slow).claude, next)
    assert.equal(next.signIn.state, 'waiting')
  } finally {
    goOn()
    FakeRunner.prototype.signIn = signIn
  }
})

test('an attempt is not dismissed or deleted while a newer one is being started', async () => {
  const stale = await openStalePage('failed')
  // The runner has started the newer one, but its answer takes a while, so the older is still stored.
  let hasStarted = () => {}
  let sendAnswer = () => {}
  const started = new Promise<void>((resolve) => (hasStarted = resolve))
  const answer = new Promise<void>((resolve) => (sendAnswer = resolve))
  const { startSignIn } = FakeRunner.prototype
  FakeRunner.prototype.startSignIn = async function (account, method) {
    const id = await startSignIn.call(this, account, method)
    hasStarted()
    await answer
    return id
  }
  try {
    const starting = start()
    await started
    assert.equal(await latest(), stale)
    assert.equal((await dismiss(stale)).status, 409)
    assert.equal((await remove(stale)).status, 409)
    sendAnswer()
    assert.equal((await starting).body.claude.signIn.state, 'waiting')
  } finally {
    sendAnswer()
    FakeRunner.prototype.startSignIn = startSignIn
  }
  await enter(fakeSignInCode)
  assert.equal((await page()).claude.status, 'connected')
})

test('a slow disconnect does not overwrite a newer sign-in', async () => {
  await start()
  await enter(fakeSignInCode)
  await page()
  // The runner has removed the account, but its answer takes a while.
  let hasRemoved = () => {}
  let sendAnswer = () => {}
  const removed = new Promise<void>((resolve) => (hasRemoved = resolve))
  const answer = new Promise<void>((resolve) => (sendAnswer = resolve))
  const { removeAccount } = FakeRunner.prototype
  FakeRunner.prototype.removeAccount = async function (account) {
    const result = await removeAccount.call(this, account)
    hasRemoved()
    await answer
    return result
  }
  try {
    const disconnecting = remove()
    await removed
    const early = await start()
    assert.equal(early.status, 409)
    assert.match(early.body.error.message, /right now/)
    assert.equal((await remove()).status, 409)
    sendAnswer()
    assert.equal((await disconnecting).status, 200)
  } finally {
    sendAnswer()
    FakeRunner.prototype.removeAccount = removeAccount
  }
  assert.deepEqual(shownBy(await page()), disconnected)
  assert.equal((await start()).status, 201)
  await enter(fakeSignInCode)
  assert.equal((await page()).claude.status, 'connected')
})

test('an account is free again after a refusal, and after a request that never finished', async () => {
  world.problems = ['Not now.']
  assert.equal((await start()).status, 503)
  assert.equal((await stored()).busyUntil, null)
  world.problems = []
  await db.update(agentAccounts).set({ busyUntil: new Date(Date.now() - 1000) }).where(eq(agentAccounts.userId, userId))
  assert.equal((await start()).status, 201)
})

test('an attempt the runner no longer knows is forgotten', async () => {
  await start()
  world.signIns.clear()
  assert.deepEqual(shownBy(await page()), disconnected)
  assert.equal((await start()).status, 201)
})

test('disconnecting removes the sign-in and says what Claude Code said', async () => {
  assert.deepEqual((await remove()).body, { output: '' })
  await start()
  await enter(fakeSignInCode)
  await page()
  const { volumeId } = await stored()
  assert.ok(world.accounts.has(volumeId))
  assert.match((await remove()).body.output, /Signed out/)
  assert.ok(!world.accounts.has(volumeId))
  assert.deepEqual(shownBy(await page()), disconnected)
})

test('Codex is an account of its own, with its own ways to sign in', async () => {
  await start()
  await enter(fakeSignInCode)
  const codex = async () => (await page()).codex
  const begin = async (method: string) => person.post('/account/agents/codex/sign-in', { method, revision: (await codex()).revision })
  assert.equal((await begin('console')).status, 400)
  assert.equal((await start('api_key')).status, 400)
  // What one page showed of Claude Code says nothing about Codex.
  assert.equal((await person.post('/account/agents/codex/sign-in', { method: 'subscription', revision: `${userId}.0` })).status, 409)

  for (const method of ['subscription', 'api_key']) {
    const begun = await begin(method)
    assert.deepEqual([begun.status, begun.body.codex.signIn.state, begun.body.claude.status], [201, 'waiting', 'connected'])
    assert.equal((await person.post('/account/agents/codex/sign-in/code', { code: fakeSignInCode, revision: begun.body.codex.revision })).status, 204)
    assert.equal((await codex()).status, 'connected')
    assert.equal(world.accounts.size >= 2, true)
    assert.equal((await person.delete(`/account/agents/codex?revision=${(await codex()).revision}`)).status, 200)
    const { claude, codex: left } = await page()
    assert.deepEqual([claude.status, left.status], ['connected', 'disconnected'])
  }
  const rows = await db.select().from(agentAccounts).where(eq(agentAccounts.userId, userId))
  assert.deepEqual(rows.map(({ provider }) => provider).sort(), ['claude', 'codex'])
  assert.notEqual(rows[0].volumeId, rows[1].volumeId)
  assert.equal((await person.post('/account/agents/other/sign-in', { method: 'subscription', revision: `${userId}.0` })).status, 404)
})

test('without Codex at the runner there is none here, but a sign-in that is left can be deleted', async () => {
  const installed = world.agents
  const listen = async () => {
    // Another address, because what is installed is remembered for a while.
    const other = createRunnerServer(new FakeRunner(world), secret)
    await new Promise<void>((resolve) => other.listen(0, '127.0.0.1', resolve))
    process.env.SPROUT_RUNNER_URL = `http://127.0.0.1:${(other.address() as AddressInfo).port}`
    return other
  }
  const revision = async () => (await page()).codex.revision
  await person.post('/account/agents/codex/sign-in', { method: 'subscription', revision: await revision() })
  await person.post('/account/agents/codex/sign-in/code', { code: fakeSignInCode, revision: await revision() })
  assert.equal((await page()).codex.status, 'connected')
  world.agents = installed.filter(({ name }) => name === 'claude')
  const other = await listen()
  try {
    assert.equal((await page()).codex.status, 'connected')
    assert.equal((await person.delete(`/account/agents/codex?revision=${await revision()}`)).status, 200)
    assert.equal((await page()).codex, null)
    const refused = await person.post('/account/agents/codex/sign-in', { method: 'subscription', revision: `${userId}.codex.9` })
    assert.deepEqual([refused.status, refused.body.error.code], [404, 'agents_not_installed'])
    assert.equal((await page()).claude.status, 'disconnected')
  } finally {
    world.agents = installed
    other.closeAllConnections()
    other.close()
  }
})

test('a runner from before there was a choice has only Claude Code', async () => {
  const url = process.env.SPROUT_RUNNER_URL!
  const old = createServer(async (request, response) => {
    if (request.url === '/agents') {
      return response.writeHead(404, { 'Content-Type': 'application/json' }).end(JSON.stringify({ error: { code: 'no_such_call', message: 'No such call.' } }))
    }
    const chunks: Buffer[] = []
    for await (const chunk of request as AsyncIterable<Buffer>) chunks.push(chunk)
    const passed = await fetch(`${url}${request.url}`, { method: 'POST', headers: { Authorization: request.headers.authorization! }, body: Buffer.concat(chunks) })
    response.writeHead(passed.status, { 'Content-Type': 'application/json' }).end(await passed.text())
  })
  await new Promise<void>((resolve) => old.listen(0, '127.0.0.1', resolve))
  process.env.SPROUT_RUNNER_URL = `http://127.0.0.1:${(old.address() as AddressInfo).port}`
  try {
    const { claude, codex } = await page()
    assert.deepEqual([claude.status, codex], ['disconnected', null])
    assert.equal((await start()).status, 201)
  } finally {
    old.closeAllConnections()
    old.close()
  }
})

test('nobody else sees or touches it, and it takes a browser session', async () => {
  await start()
  const other = (await signUpOwner('Other')).client
  assert.deepEqual(shownBy(await page(other)), disconnected)
  const revision = await latest()
  assert.equal((await enter(fakeSignInCode, revision, other)).status, 409)
  assert.equal((await other.post('/account/agents/claude/sign-in/cancel', { revision })).status, 409)
  assert.equal((await other.delete(`/account/agents/claude/sign-in?revision=${revision}`)).status, 409)
  assert.equal((await other.delete(`/account/agents/claude?revision=${revision}`)).status, 409)
  assert.equal((await page()).claude.signIn.state, 'waiting')

  const { token } = (await person.post('/tokens', { name: 'script' })).body
  for (const [method, path, body] of [
    ['GET', '', undefined],
    ['POST', '/claude/sign-in', { method: 'subscription', revision }],
    ['POST', '/claude/sign-in/code', { code: 'x', revision }],
    ['POST', '/claude/sign-in/cancel', { revision }],
    ['DELETE', `/claude/sign-in?revision=${revision}`, undefined],
    ['DELETE', `/claude?revision=${revision}`, undefined],
  ] as const) {
    const withToken = await createClient().request(method, `/account/agents${path}`, body, { Authorization: `Bearer ${token}` })
    assert.equal(withToken.status, 403, `${method} ${path}`)
    assert.equal((await createClient().request(method, `/account/agents${path}`, body)).status, 401)
  }
})

test('a tab left open by one person changes nothing once another has signed in, however alike their accounts are', async () => {
  const first = { client: person, userId }
  const { client, session } = await signUpOwner('Second')
  const second = { client, userId: session.user.id as string }
  const as = (who: typeof first) => ({ client: person, userId } = who)

  const stages = {
    'never connected': async () => {},
    waiting: async () => void (await start()),
    failed: async () => void (await enter('wrong')),
    connected: async () => void (await connect()),
    disconnected: async () => void (await remove()),
  }
  for (const [stage, reach] of Object.entries(stages)) {
    // Both get there the same way, so their accounts have changed equally often.
    as(first)
    await reach()
    const shown = (await page()).claude
    as(second)
    await reach()
    const own = (await page()).claude
    const before = await stored()
    assert.equal(shown.revision.split('.')[1], own.revision.split('.')[1], stage)
    assert.notEqual(shown.revision, own.revision, stage)

    // The first person's tab now sends the second one's cookie.
    const signIns = structuredClone([...world.signIns].map(([id, { status }]) => [id, status]))
    for (const [name, act] of Object.entries({
      start: () => start('console', shown.revision),
      'send code': () => enter(fakeSignInCode, shown.revision),
      cancel: () => cancel(shown.revision),
      dismiss: () => dismiss(shown.revision),
      disconnect: () => remove(shown.revision),
    })) {
      const refused = await act()
      assert.equal(refused.status, 409, `${name} when ${stage}`)
      assert.match(refused.body.error.message, /nothing was done/, `${name} when ${stage}`)
    }
    assert.deepEqual((await page()).claude, own, stage)
    if (before) {
      assert.deepEqual(await stored(), before, stage)
      assert.equal(world.accounts.has(before.volumeId), stage === 'connected', stage)
    }
    assert.deepEqual([...world.signIns].map(([id, { status }]) => [id, status]), signIns, stage)
  }
})

test('a runner that is away, not ready or has another secret changes nothing', async () => {
  await start()
  await enter(fakeSignInCode)
  assert.equal((await page()).claude.status, 'connected')

  world.problems = ['A detail about the server.']
  const notReady = await start()
  assert.equal(notReady.status, 503)
  assert.ok(!notReady.body.error.message.includes('detail'))
  process.env.SPROUT_RUNNER_SECRET = 'another-secret-0123456789-0123456789'
  assert.equal((await remove()).status, 503)
  process.env.SPROUT_RUNNER_URL = 'http://127.0.0.1:1'
  assert.equal((await remove()).status, 503)
  // What is stored is shown without asking the runner.
  assert.equal((await page()).claude.status, 'connected')
})

test('attempts are limited', async () => {
  const statuses: number[] = []
  for (let i = 0; i < 25; i++) {
    statuses.push((await start()).status)
    await cancel()
  }
  assert.equal(statuses[0], 201)
  assert.equal(statuses.at(-1), 429)
})
