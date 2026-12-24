import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { describe, test } from 'node:test'
import { setTimeout as sleep } from 'node:timers/promises'
import { type AgentStep, type FakeOptions, FakeRunner, FakeWorld, fakeSignInCode } from '../fake.ts'
import type { AllowedPush, FetchInput } from '../runner.ts'
import { testRunner } from './contract.ts'

const url = 'https://code.example/acme/app.git'
const commit = (digit: string) => digit.repeat(40)
const repository: FetchInput = {
  repository: 'acme/app',
  url,
  branches: [{ name: 'main', commit: commit('a') }],
  token: 'fetch-token-value',
}

function createWorld(options: FakeOptions = {}) {
  const world = new FakeWorld({ agent: (prompt) => JSON.parse(prompt) as AgentStep[], ...options })
  world.repositories.set(url, new Map([['main', commit('a')]]))
  return world
}

testRunner('the in-memory runner', async (limits) => {
  const world = createWorld({ limits })
  const branches = world.repositories.get(url)!
  const runner = new FakeRunner(world)
  return {
    runner,
    signInCode: fakeSignInCode,
    repository,
    prompt: (steps) => JSON.stringify(steps),
    branch: async (name) => branches.get(name) ?? null,
    moveBranch: async (name, to) => void branches.set(name, to),
    commits: [commit('b'), commit('c')],
    restart: async () => new FakeRunner(world),
    // Ends what is still going on, so that no timer keeps the process alive.
    close: async () => {
      for (const run of await runner.list()) await runner.remove(run)
    },
  }
})

describe('what only the in-memory runner can be made to do', () => {
  const name = 'sprout/spr-1-abcd/1-first'
  const allowed: AllowedPush = {
    repository: 'acme/app',
    url,
    prefix: 'sprout/spr-1-abcd',
    branches: [{ name, commit: commit('b'), expected: null, mayRewrite: true }],
    startingBranch: 'main',
    startingCommit: commit('a'),
    committerEmail: 'ada@example.com',
    allowWorkflowChanges: false,
    token: 'push-token-value',
  }
  const ask: AgentStep = {
    do: 'ask',
    request: {
      kind: 'publish',
      repository: 'acme/app',
      branches: [{ name, commit: commit('b'), title: 'First', description: '' }],
    },
  }

  async function startPublishing(options: FakeOptions) {
    const world = createWorld(options)
    const runner = new FakeRunner(world)
    const account = randomUUID()
    world.accounts.set(account, { kind: 'fake', expiresAt: null })
    const run = randomUUID()
    await runner.startStage(run, 'work', { account, prompt: JSON.stringify([ask]) })
    while ((await runner.requests(run)).length === 0) await sleep(1)
    const [request] = await runner.requests(run)
    return { world, runner, run, request }
  }

  test('a push already under way when the run is stopped still finishes', async () => {
    let letGo = () => {}
    const held = new Promise<void>((resolve) => (letGo = resolve))
    const { world, runner, run, request } = await startPublishing({ beforePush: () => held })
    const push = runner.publish(run, request.id, allowed)
    // Asking again while it is under way waits for the same push.
    const again = runner.publish(run, request.id, allowed)
    await runner.stop(run)
    letGo()
    assert.equal((await push).result, 'pushed')
    assert.deepEqual(await again, await push)
    assert.equal(world.repositories.get(url)!.get(name), commit('b'))
  })

  test('a push whose answer is lost is unknown, and is not tried again', async () => {
    let pushes = 0
    const beforePush = async () => {
      pushes++
      throw new Error('connection lost')
    }
    const { runner, run, request } = await startPublishing({ beforePush })
    assert.deepEqual(await runner.publish(run, request.id, allowed), { result: 'unknown' })
    assert.deepEqual(await runner.publish(run, request.id, allowed), { result: 'unknown' })
    assert.equal(pushes, 1)
    await runner.remove(run)
  })

  test('nothing starts while the check reports a problem', async () => {
    const world = createWorld()
    const runner = new FakeRunner(world)
    world.problems = ['A test container reached the internet.']
    assert.deepEqual(await runner.check(), { ready: false, problems: world.problems })
    await assert.rejects(runner.startSignIn(randomUUID(), 'subscription'), { code: 'not_ready' })
    await assert.rejects(runner.startStage(randomUUID(), 'fetch', repository), { code: 'not_ready' })
    assert.deepEqual(await runner.list(), [])
  })
})
