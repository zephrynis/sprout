import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import type { AddressInfo } from 'node:net'
import { after, before, test } from 'node:test'
import { type AgentStep, FakeRunner, FakeWorld, fakeSignInCode } from '../fake.ts'
import { createRunnerServer, maxEvents } from '../server.ts'

const secret = 'secret-for-these-tests-0123456789'
const logged: string[] = []
/** What the pretend agent does next. */
let steps: AgentStep[] = []
const { error } = console
let server: ReturnType<typeof createRunnerServer>
let url: string

before(async () => {
  console.error = (...values) => void logged.push(values.join(' '))
  server = createRunnerServer(new FakeRunner(new FakeWorld({ agent: () => steps })), secret)
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
})
after(() => {
  console.error = error
  server.closeAllConnections()
  server.close()
})

async function send(call: string, body: string, authorization = `Bearer ${secret}`, method = 'POST') {
  const response = await fetch(`${url}/${call}`, { method, headers: { Authorization: authorization }, ...(method === 'POST' && { body }) })
  return { status: response.status, body: (await response.json()) as { result?: any; error?: { code: string; message: string } } }
}
const call = (name: string, ...values: unknown[]) => send(name, JSON.stringify(values))

test('needs a secret that is long enough, and the right one', async () => {
  for (const short of ['', 'short']) assert.throws(() => createRunnerServer(new FakeRunner(), short), /at least/)
  for (const wrong of ['', secret, `Bearer ${secret}x`, 'Bearer ', `Basic ${secret}`]) {
    assert.equal((await send('check', '[]', wrong)).status, 401)
  }
  assert.deepEqual(await call('check'), { status: 200, body: { result: { ready: true, problems: [] } } })
})

test('signs someone in and out', async () => {
  const account = randomUUID()
  const id = (await call('startSignIn', account, 'subscription')).body.result as string
  assert.equal((await call('signIn', id)).body.result.state, 'waiting')
  assert.deepEqual((await call('enterCode', id, fakeSignInCode)).body, { result: null })
  assert.equal((await call('signIn', id)).body.result.state, 'done')
  assert.match((await call('removeAccount', account)).body.result.output, /Signed out/)
})

test('offers only the calls the API needs, and passes on refusals', async () => {
  for (const name of ['close', 'constructor', 'toString', '__proto__', '', 'check/']) {
    assert.equal((await call(name)).status, 404, name)
  }
  assert.equal((await send('check', '', undefined, 'GET')).status, 404)
  assert.equal((await call('signIn', randomUUID())).status, 404)
  assert.equal((await call('startSignIn', '../x', 'subscription')).status, 400)
  const account = randomUUID()
  await call('startSignIn', account, 'console')
  assert.equal((await call('startSignIn', account, 'console')).body.error?.code, 'conflict')
})

test('starts a run, hands over its events in parts, and ends and removes it', async () => {
  const account = randomUUID()
  const id = (await call('startSignIn', account, 'subscription')).body.result as string
  await call('enterCode', id, fakeSignInCode)
  const run = randomUUID()
  // As long as a prompt may be, with characters that take three bytes each.
  const said = '€'.repeat(150_000)
  steps = [...Array.from({ length: maxEvents + 5 }, (_, i): AgentStep => ({ do: 'say', text: String(i) })), { do: 'hang' }]
  assert.deepEqual((await call('startStage', run, 'work', { account, prompt: said })).body, { result: null })
  assert.equal((await call('startStage', randomUUID(), 'work', { account, prompt: 'x'.repeat(200_001) })).status, 400)

  // It answers at once with what there is, although the run goes on.
  let events: { cursor: number; text: string }[] = []
  while (events.length < maxEvents) events = (await call('events', run, 0)).body.result
  assert.equal(events.length, maxEvents)
  let rest: typeof events = []
  while (rest.length < 5) rest = (await call('events', run, events.at(-1)!.cursor)).body.result
  assert.deepEqual([...events, ...rest].map(({ text }) => text), steps.slice(0, -1).map((_, i) => String(i)))
  assert.deepEqual((await call('events', run, rest.at(-1)!.cursor)).body.result, [])

  assert.equal((await call('status', run)).body.result.work.state, 'running')
  assert.deepEqual((await call('list')).body.result, [run])
  await call('stop', run)
  assert.deepEqual((await call('status', run)).body.result.work.end, { outcome: 'stopped' })
  assert.equal((await call('startStage', run, 'work', { account, prompt: 'x' })).body.error?.code, 'stopped')
  await call('remove', run)
  assert.equal((await call('status', run)).status, 404)
})

test('hands over one request at a time, and takes what is allowed for a tall stack', async () => {
  const account = randomUUID()
  await call('enterCode', (await call('startSignIn', account, 'subscription')).body.result, fakeSignInCode)
  const run = randomUUID()
  const prefix = 'sprout/spr-1-abcd'
  const commit = (i: number) => String(i + 10).padStart(40, 'a')
  const branches = Array.from({ length: 50 }, (_, i) => ({ name: `${prefix}/${'n'.repeat(80)}-${i}`, commit: commit(i) }))
  const repository = 'acme/app'
  steps = [
    { do: 'ask', request: { kind: 'publish', repository, branches: branches.map((branch) => ({ ...branch, title: 'x', description: '' })) } },
    { do: 'hang' },
  ]
  await call('startStage', run, 'work', { account, prompt: 'x', publish: { prefix, committerEmail: 'ada@example.com' } })
  let requests: { id: string }[] = []
  while (requests.length === 0) requests = (await call('requests', run)).body.result
  assert.equal(requests.length, 1)
  const [{ id }] = requests
  const allowed = {
    ...{ repository, url: 'https://code.example/acme/app.git', prefix, startingBranch: 'main', startingCommit: commit(0) },
    ...{ committerEmail: 'ada@example.com', allowWorkflowChanges: false, token: 'push-token-value' },
    branches: branches.map((branch, i) => ({
      ...{ ...branch, expected: null, mayRewrite: true },
      above: branches.slice(i + 1).map((upper) => ({ ...upper, base: branch.commit })),
    })),
  }
  assert.ok(JSON.stringify(allowed).length > 200_000)
  assert.equal((await call('published', run, id)).body.result, null)
  // The code host knows no such repository.
  const refused = { result: 'refused', reason: 'The repository could not be reached.' }
  assert.deepEqual((await call('publish', run, id, allowed)).body.result, refused)
  assert.deepEqual((await call('published', run, id)).body.result, refused)
  assert.deepEqual((await call('answer', run, id, { ok: false, message: '\u0001'.repeat(10_000) })).body, { result: null })
  assert.deepEqual((await call('requests', run)).body.result, [])
  await call('remove', run)
})

test('repeats nothing of what it was sent, not in answers and not in the log', async () => {
  const id = (await call('startSignIn', randomUUID(), 'subscription')).body.result as string
  const marker = 'very-private-code'
  const answers = [
    await send('enterCode', marker),
    await send('enterCode', `["${id}", "${marker}`),
    await send('enterCode', JSON.stringify({ code: marker })),
    await call('enterCode', id, `${marker}\nx`),
    await call('enterCode', id, { [marker]: marker }),
    await call('enterCode', marker, marker),
    await call('enterCode', id, marker.repeat(5000)),
  ]
  for (const { status } of answers) assert.equal(status, 400)
  await call('enterCode', id, marker)
  assert.ok(!JSON.stringify([answers, logged, await call('signIn', id)]).includes(marker))
})
