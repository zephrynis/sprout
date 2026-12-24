/** Signing in to Claude Code from the account page, against the runner's server with its in-memory stand-in. */
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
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
const start = (method = 'subscription', client = person) => client.post('/account/agents/claude/sign-in', { method })
const enter = (code: string, client = person) => client.post('/account/agents/claude/sign-in/code', { code })
const stored = async () => (await db.select().from(agentAccounts).where(eq(agentAccounts.userId, userId)))[0]
/** What the page asks for while it shows this attempt, by default the latest one. */
const dismiss = async (attempt?: string | null) => person.delete(`/account/agents/claude/sign-in?attempt=${attempt ?? (await stored()).signInId}`)
const remove = async (attempt?: string | null) => {
  const shown = attempt ?? (await stored())?.signInId
  return person.delete(`/account/agents/claude${shown ? `?attempt=${shown}` : ''}`)
}
const disconnected = { status: 'disconnected', kind: null, expiresAt: null, signIn: null }

test('is absent until a runner is set up', async () => {
  delete process.env.SPROUT_RUNNER_URL
  assert.deepEqual(await page(), { installed: false, claude: null })
  assert.equal((await start()).status, 404)
  process.env.SPROUT_RUNNER_URL = ''
  assert.equal((await page()).installed, false)
})

test('signs in with the code, and keeps neither the code nor what was printed', async () => {
  assert.deepEqual(await page(), { installed: true, claude: disconnected })
  const started = await start()
  assert.equal(started.status, 201)
  assert.equal(started.body.claude.signIn.state, 'waiting')
  assert.match(started.body.claude.signIn.output, /https:\/\//)

  // The page can be closed and opened again meanwhile.
  assert.equal((await page()).claude.signIn.state, 'waiting')
  const entered = await enter(` ${fakeSignInCode}\n`)
  assert.deepEqual([entered.status, entered.body], [204, null])
  assert.deepEqual(await page(), { installed: true, claude: { ...disconnected, status: 'connected', kind: 'fake' } })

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
  const cancelled = await dismiss()
  assert.deepEqual([cancelled.body.claude.status, cancelled.body.claude.signIn.state], ['disconnected', 'cancelled'])
  // Shown until it is cleared away.
  assert.equal((await page()).claude.signIn.state, 'cancelled')
  assert.deepEqual((await dismiss()).body.claude, disconnected)
  assert.equal((await person.delete('/account/agents/claude/sign-in')).status, 400)
  assert.equal((await start()).status, 201)
})

test('a sign-in that finished while nobody looked still counts, also when it is cancelled late', async () => {
  await start()
  await enter(fakeSignInCode)
  assert.equal((await dismiss()).body.claude.status, 'connected')
})

test('a sign-in that was saved before the attempt was cancelled is shown, and can be removed', async () => {
  await start()
  const { volumeId } = await stored()
  world.accounts.set(volumeId, { kind: 'fake', expiresAt: null })
  const { claude } = (await dismiss()).body
  assert.deepEqual(claude, { ...disconnected, status: 'connected', kind: 'fake' })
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
        assert.deepEqual((await page()).claude, disconnected)
      }
    } finally {
      world.accountsUnreadable = false
    }
    if (end !== 'remove') assert.deepEqual((await page()).claude, { ...disconnected, status: 'connected', kind: 'fake' })
    await remove()
  }
})

/** Leaves a page open that shows an attempt which failed, or of which nobody knows how it ended. */
async function openStalePage(state: 'failed' | 'unknown') {
  await start()
  await enter(state === 'failed' ? 'wrong' : fakeSignInCode)
  world.accountsUnreadable = state === 'unknown'
  const { signIn } = (await page()).claude
  world.accountsUnreadable = false
  assert.equal(signIn.state, state)
  // Nothing is left of it when the other page connects.
  if (state === 'unknown') await remove(signIn.id)
  return signIn.id as string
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
  const { id } = (await start()).body.claude.signIn
  assert.notEqual(id, stale)
  assert.equal((await dismiss(stale)).status, 409)
  assert.deepEqual([(await page()).claude.signIn.id, (await page()).claude.signIn.state], [id, 'waiting'])
  // Nor does a page that showed no attempt at all.
  assert.equal((await person.delete('/account/agents/claude')).status, 409)
  assert.equal((await page()).claude.signIn.state, 'waiting')

  await enter('wrong')
  assert.equal((await dismiss(stale)).status, 409)
  assert.deepEqual([(await page()).claude.signIn.id, (await page()).claude.signIn.state], [id, 'failed'])
  assert.deepEqual((await dismiss(id)).body.claude, disconnected)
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
    assert.equal((await stored()).signInId, stale)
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
  assert.deepEqual((await page()).claude, disconnected)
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
  assert.deepEqual((await page()).claude, disconnected)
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
  assert.deepEqual((await page()).claude, disconnected)
})

test('nobody else sees or touches it, and it takes a browser session', async () => {
  await start()
  const other = (await signUpOwner('Other')).client
  assert.deepEqual((await page(other)).claude, disconnected)
  assert.equal((await enter(fakeSignInCode, other)).status, 409)
  await other.delete('/account/agents/claude/sign-in')
  await other.delete('/account/agents/claude')
  assert.equal((await page()).claude.signIn.state, 'waiting')

  const { token } = (await person.post('/tokens', { name: 'script' })).body
  for (const [method, path, body] of [
    ['GET', '', undefined],
    ['POST', '/claude/sign-in', { method: 'subscription' }],
    ['POST', '/claude/sign-in/code', { code: 'x' }],
    ['DELETE', '/claude/sign-in', undefined],
    ['DELETE', '/claude', undefined],
  ] as const) {
    const withToken = await createClient().request(method, `/account/agents${path}`, body, { Authorization: `Bearer ${token}` })
    assert.equal(withToken.status, 403, `${method} ${path}`)
    assert.equal((await createClient().request(method, `/account/agents${path}`, body)).status, 401)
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
    await dismiss()
  }
  assert.equal(statuses[0], 201)
  assert.equal(statuses.at(-1), 429)
})
