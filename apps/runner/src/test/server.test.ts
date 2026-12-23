import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import type { AddressInfo } from 'node:net'
import { after, before, test } from 'node:test'
import { FakeRunner, FakeWorld, fakeSignInCode } from '../fake.ts'
import { createRunnerServer } from '../server.ts'

const secret = 'secret-for-these-tests-0123456789'
const logged: string[] = []
const { error } = console
let server: ReturnType<typeof createRunnerServer>
let url: string

before(async () => {
  console.error = (...values) => void logged.push(values.join(' '))
  server = createRunnerServer(new FakeRunner(new FakeWorld()), secret)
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
  for (const name of ['startStage', 'publish', 'list', 'constructor', 'toString', '__proto__', '', 'check/']) {
    assert.equal((await call(name)).status, 404, name)
  }
  assert.equal((await send('check', '', undefined, 'GET')).status, 404)
  assert.equal((await call('signIn', randomUUID())).status, 404)
  assert.equal((await call('startSignIn', '../x', 'subscription')).status, 400)
  const account = randomUUID()
  await call('startSignIn', account, 'console')
  assert.equal((await call('startSignIn', account, 'console')).body.error?.code, 'conflict')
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
