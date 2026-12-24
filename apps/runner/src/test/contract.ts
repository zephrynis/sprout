/**
 * What every runner must do, whatever it runs containers with. A backend calls `testRunner` with
 * a way to set itself up. It says nothing about isolation, which needs real containers and has
 * tests of its own.
 */
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { afterEach, beforeEach, describe, test } from 'node:test'
import { setTimeout as sleep } from 'node:timers/promises'
import { RunnerError, type RunnerErrorCode } from '../error.ts'
import type { AgentStep } from '../fake.ts'
import {
  type AgentRequest,
  type AllowedPush,
  type FetchInput,
  type Limits,
  type RunId,
  type Runner,
  type RunnerEvent,
  type Stage,
  type StageEnd,
  maxEventText,
} from '../runner.ts'

export interface Setup {
  runner: Runner
  /** A code the sign-in accepts. */
  signInCode: string
  /** A repository with one branch. */
  repository: FetchInput
  /** A prompt that makes the agent, which is never the real one, take these steps. */
  prompt(steps: AgentStep[]): string
  /** Where a branch of the repository is on the code host, or null. */
  branch(name: string): Promise<string | null>
  /** Moves a branch behind Sprout's back. */
  moveBranch(name: string, commit: string): Promise<void>
  /** Commits that a publish request can name, each on top of the one before. */
  commits: string[]
  /** A new runner over the same containers, as after a restart. The old one is not used again. */
  restart(): Promise<Runner>
  close(): Promise<void>
}

/** Addresses that must never reach git. `URL` accepts many of them, after quietly repairing them. */
const badUrls = [
  'file:///etc',
  'ssh://git@example.com/a/b',
  'http://example.com/a/b',
  '--upload-pack=x',
  // Without a proper `https://` and host.
  'https:example.org/a',
  'https:/example.org/a',
  'https:///example.org/a',
  'https:\\\\example.org\\a',
  'https://example.org\\a',
  'https://',
  'https://example.org',
  'https://:443/a',
  'https://example.org:/a',
  'https://example.org:99999/a',
  // With control characters or spaces, raw or escaped.
  'https://example.org/a\n',
  'https://example.org/a\nb',
  'https://exam\nple.org/a',
  'ht\ntps://example.org/a',
  'https://example.org/a\rb',
  'https://example.org/a\tb',
  'https://example.org/a\0b',
  'https://example.org/a\0',
  'https://example.org/a\x7fb',
  '\0https://example.org/a',
  ' https://example.org/a',
  'https://example.org/a ',
  'https://example.org/a b',
  'https://example.org/a%0ab',
  'https://example.org/a%00b',
  // With more than an address, or a path that changes when it is read.
  'https://me:secret@example.com/a/b',
  'https://me@example.com/a/b',
  'https://@example.com/a/b',
  'https://example.org/a?b',
  'https://example.org/a?',
  'https://example.org/a#b',
  'https://example.org/a#',
  'https://example.org/a/../b',
  'https://example.org//a',
]

export type CreateSetup = (limits?: Partial<Limits>) => Promise<Setup>

const refuses = (promise: Promise<unknown>, code: RunnerErrorCode) =>
  assert.rejects(promise, (error) => {
    assert.ok(error instanceof RunnerError, String(error))
    assert.equal(error.code, code, error.message)
    return true
  })

/** `slowness` stretches the time limits that are tested, for backends that need a while to start something. */
export function testRunner(name: string, create: CreateSetup, { patienceMs = 5000, slowness = 1 } = {}) {
  describe(name, () => {
    let setup: Setup
    let runner: Runner

    async function use(limits?: Partial<Limits>) {
      await setup?.close()
      setup = await create(limits)
      runner = setup.runner
    }
    beforeEach(() => use())
    afterEach(() => setup.close())

    async function until<T>(what: string, read: () => Promise<T | null | undefined | false>): Promise<T> {
      const deadline = Date.now() + patienceMs
      while (Date.now() < deadline) {
        const value = await read()
        if (value) return value
        await sleep(5)
      }
      assert.fail(`Timed out waiting for ${what}.`)
    }

    async function connect(account: string = randomUUID()) {
      const id = await runner.startSignIn(account, 'subscription')
      await runner.enterCode(id, setup.signInCode)
      await until('the sign-in', async () => (await runner.signIn(id)).state === 'done')
      return account
    }

    async function work(steps: AgentStep[], account?: string): Promise<RunId> {
      const run = randomUUID()
      await runner.startStage(run, 'work', { account: account ?? (await connect()), prompt: setup.prompt(steps) })
      return run
    }

    const ended = (run: RunId, stage: Stage = 'work'): Promise<StageEnd> =>
      until(`the ${stage} stage to end`, async () => {
        const status = (await runner.status(run))[stage]
        return status.state === 'ended' && status.end
      })

    const nextRequest = (run: RunId): Promise<AgentRequest> => until('a request', async () => (await runner.requests(run))[0])

    async function read(run: RunId, after = 0) {
      const events: RunnerEvent[] = []
      for await (const event of runner.events(run, after)) events.push(event)
      return events
    }

    const texts = (events: RunnerEvent[]) => events.map((event) => (event.kind === 'message' ? event.text : event.kind))

    const prefix = 'sprout/spr-1-abcd'
    const first = `${prefix}/1-first`
    const second = `${prefix}/2-second`

    const ask = (names: string[] = [first], commits = setup.commits): AgentStep => ({
      do: 'ask',
      request: {
        kind: 'publish',
        repository: setup.repository.repository,
        branches: names.map((branch, i) => ({ name: branch, commit: commits[i], title: branch, description: '' })),
      },
    })

    const allow = (names: string[] = [first], commits = setup.commits): AllowedPush => ({
      repository: setup.repository.repository,
      url: setup.repository.url,
      prefix,
      branches: names.map((branch, i) => ({ name: branch, commit: commits[i], expected: null, mayRewrite: true })),
      startingBranch: 'main',
      startingCommit: setup.repository.branches[0].commit,
      committerEmail: 'ada@example.com',
      allowWorkflowChanges: false,
      token: 'push-token-value',
    })

    describe('signing in', () => {
      test('is ready, relays the output and reports only the account details', async () => {
        assert.deepEqual(await runner.check(), { ready: true, problems: [] })
        const id = await runner.startSignIn(randomUUID(), 'subscription')
        const waiting = await until('the address', async () => {
          const status = await runner.signIn(id)
          return status.output.includes('https://') && status
        })
        assert.equal(waiting.state, 'waiting')
        await runner.enterCode(id, setup.signInCode)
        const done = await until('the sign-in', async () => {
          const status = await runner.signIn(id)
          return status.state === 'done' && status
        })
        assert.deepEqual(Object.keys(done.account).sort(), ['expiresAt', 'kind'])
        assert.ok(!JSON.stringify(done).includes(setup.signInCode))
        await refuses(runner.enterCode(id, setup.signInCode), 'conflict')
      })

      test('a wrong code, a cancelled attempt and a slow one connect nothing', async () => {
        await use({ signInMs: 300 * slowness })
        const attempts = {
          failed: (id: string) => runner.enterCode(id, 'wrong-code-value'),
          cancelled: (id: string) => runner.cancelSignIn(id),
          timed_out: async () => {},
        }
        for (const [state, act] of Object.entries(attempts)) {
          const account = randomUUID()
          const id = await runner.startSignIn(account, 'subscription')
          await act(id)
          const status = await until(state, async () => {
            const now = await runner.signIn(id)
            return now.state !== 'waiting' && now
          })
          assert.equal(status.state, state)
          assert.ok(!status.output.includes('wrong-code-value'))
          assert.equal(await runner.account(account), null)
          await refuses(runner.startStage(randomUUID(), 'work', { account, prompt: 'x' }), 'not_found')
        }
      })

      test('signs in with a plan or with API billing, and nothing else', async () => {
        const id = await runner.startSignIn(randomUUID(), 'console')
        assert.equal((await runner.signIn(id)).state, 'waiting')
        await runner.cancelSignIn(id)
        for (const method of ['bedrock', '--help', '__proto__', undefined]) {
          await refuses(runner.startSignIn(randomUUID(), method as never), 'invalid')
        }
      })

      test('an account does one thing at a time', async () => {
        const account = randomUUID()
        const id = await runner.startSignIn(account, 'subscription')
        await refuses(runner.startSignIn(account, 'subscription'), 'conflict')
        await refuses(runner.account(account), 'conflict')
        await runner.cancelSignIn(id)
        await runner.cancelSignIn(id)
        await connect(account)
        assert.deepEqual(Object.keys((await runner.account(account))!).sort(), ['expiresAt', 'kind'])

        const run = await work([{ do: 'hang' }], account)
        await refuses(work([], account), 'conflict')
        await refuses(runner.startSignIn(account, 'subscription'), 'conflict')
        await refuses(runner.removeAccount(account), 'conflict')
        // Someone else's account is not affected.
        await ended(await work([]))

        await runner.stop(run)
        await ended(await work([], account))
      })

      test('a removed account is gone, and removing it twice is fine', async () => {
        const account = await connect()
        assert.match((await runner.removeAccount(account)).output, /signed out/i)
        assert.deepEqual(await runner.removeAccount(account), { output: '' })
        assert.equal(await runner.account(account), null)
        await refuses(work([], account), 'not_found')
      })
    })

    describe('stages', () => {
      test('fetches, works and says how it went', async () => {
        const account = await connect()
        const run = randomUUID()
        await runner.startStage(run, 'fetch', setup.repository)
        assert.deepEqual(await ended(run, 'fetch'), { outcome: 'done' })
        assert.equal((await runner.status(run)).work.state, 'not_started')
        await runner.startStage(run, 'work', { account, prompt: setup.prompt([{ do: 'say', text: 'Hello' }]) })
        assert.deepEqual(await ended(run), { outcome: 'done' })
        assert.deepEqual(await runner.list(), [run])
      })

      test('a commit that is not there fails the fetch, which can be tried again', async () => {
        const run = randomUUID()
        const branches = [{ name: 'main', commit: 'f'.repeat(40) }]
        await runner.startStage(run, 'fetch', { ...setup.repository, branches })
        const end = await ended(run, 'fetch')
        assert.ok(end.outcome === 'failed' && end.reason === 'error')
        assert.ok(!end.message.includes(setup.repository.token))
        await runner.startStage(run, 'fetch', setup.repository)
        assert.deepEqual(await ended(run, 'fetch'), { outcome: 'done' })
      })

      test('a run works only once, but can fetch while it works', async () => {
        const run = await work([{ do: 'ask', request: { kind: 'open', repository: setup.repository.repository } }])
        const again = { account: await connect(), prompt: 'x' }
        await refuses(runner.startStage(run, 'work', again), 'conflict')
        const request = await nextRequest(run)
        assert.equal(request.kind, 'open')
        await runner.startStage(run, 'fetch', setup.repository)
        assert.deepEqual(await ended(run, 'fetch'), { outcome: 'done' })
        assert.equal((await runner.status(run)).work.state, 'running')
        await runner.answer(run, request.id, { ok: true, message: 'Opened.' })
        assert.deepEqual(await ended(run), { outcome: 'done' })
        await refuses(runner.startStage(run, 'work', again), 'conflict')
      })

      test('takes no orders beyond the few values it checks', async () => {
        const account = await connect()
        const start = (stage: string, input: object, run: string = randomUUID()) =>
          runner.startStage(run, stage as Stage, input as never)
        const fetch = setup.repository
        const branch = fetch.branches[0]

        for (const extra of [{ image: 'evil' }, { mounts: ['/:/host'] }, { user: 'root' }, { limits: {} }, { network: 'host' }]) {
          await refuses(start('work', { account, prompt: 'x', ...extra }), 'invalid')
          await refuses(start('fetch', { ...fetch, ...extra }), 'invalid')
        }
        await refuses(start('push', fetch), 'invalid')
        await refuses(start('work', { account: '../someone', prompt: 'x' }), 'invalid')
        await refuses(start('fetch', fetch, '--privileged'), 'invalid')
        for (const url of badUrls) {
          await assert.rejects(start('fetch', { ...fetch, url }), { code: 'invalid' }, JSON.stringify(url))
        }
        for (const repository of ['../../etc', 'a/..', 'a/.git', 'a', '/a/b', 'a/-b']) {
          await refuses(start('fetch', { ...fetch, repository }), 'invalid')
        }
        for (const name of ['-f', 'a..b', 'a.lock', 'a b', 'a:b', '+a', '/a', 'a//b', '@{1}']) {
          await refuses(start('fetch', { ...fetch, branches: [{ ...branch, name }] }), 'invalid')
        }
        await refuses(start('fetch', { ...fetch, branches: [{ ...branch, commit: 'HEAD' }] }), 'invalid')
        await refuses(start('fetch', { ...fetch, token: 'one\ntwo' }), 'invalid')
        assert.deepEqual(await runner.list(), [])
      })

      test('a refusal does not repeat a secret', async () => {
        const token = 'secret-token\nvalue'
        await assert.rejects(
          runner.startStage(randomUUID(), 'fetch', { ...setup.repository, token }),
          (error: Error) => !error.message.includes('secret-token'),
        )
      })

      test('reports why the agent failed', async () => {
        const ends: Extract<StageEnd, { outcome: 'failed' }>[] = [
          { outcome: 'failed', reason: 'usage_limit', message: 'Limit reached', resetsAt: '2026-12-24T10:00:00.000Z' },
          { outcome: 'failed', reason: 'signed_out', message: 'Signed out' },
          { outcome: 'failed', reason: 'error', message: 'Crashed' },
        ]
        for (const end of ends) assert.deepEqual(await ended(await work([{ do: 'fail', end }])), end)
      })

      test('ends a run that is silent or takes too long', async () => {
        await use({ silenceMs: 200 * slowness })
        assert.deepEqual(await ended(await work([{ do: 'hang' }])), { outcome: 'timed_out', limit: 'silence' })
        await use({ totalMs: 200 * slowness })
        assert.deepEqual(await ended(await work([{ do: 'hang' }])), { outcome: 'timed_out', limit: 'total' })
      })
    })

    test('fetching, waiting and working share one limit, also after restarts', async () => {
      const totalMs = 2000 * slowness
      await use({ totalMs })
      const account = await connect()
      const run = randomUUID()
      await runner.startStage(run, 'fetch', setup.repository)
      const began = Date.now()
      assert.deepEqual(await ended(run, 'fetch'), { outcome: 'done' })
      runner = await setup.restart()
      await sleep(Math.max(0, began + totalMs * 0.6 - Date.now()))
      await runner.startStage(run, 'work', { account, prompt: setup.prompt([{ do: 'hang' }]) })
      runner = await setup.restart()
      assert.deepEqual(await ended(run), { outcome: 'timed_out', limit: 'total' })
      // With a limit of its own the work would have gone on for much longer than this.
      const { work } = await runner.status(run)
      assert.ok(work.state === 'ended')
      const took = Date.parse(work.endedAt) - began
      assert.ok(took < totalMs * 1.4, `${took} of ${totalMs} ms`)
    })

    test('nothing starts once that time is over, also after a restart', async () => {
      await use({ totalMs: 1000 * slowness })
      const account = await connect()
      const run = randomUUID()
      await runner.startStage(run, 'fetch', setup.repository)
      const began = Date.now()
      await ended(run, 'fetch')
      await sleep(Math.max(0, began + 1000 * slowness - Date.now()))
      runner = await setup.restart()
      await refuses(runner.startStage(run, 'work', { account, prompt: setup.prompt([]) }), 'timed_out')
      await refuses(runner.startStage(run, 'fetch', setup.repository), 'timed_out')
      assert.equal((await runner.status(run)).work.state, 'not_started')
      // Another run has its own time.
      assert.deepEqual(await ended(await work([], account)), { outcome: 'done' })
    })

    describe('events', () => {
      test('come in order, continue from a cursor, and are followed while the run works', async () => {
        const repository = setup.repository.repository
        const run = await work([
          { do: 'say', text: 'one' },
          { do: 'run', command: 'npm test', exitCode: 1, output: 'failed' },
          { do: 'change', repository, files: ['src/a.ts'] },
          { do: 'ask', request: { kind: 'sync', repository } },
          { do: 'say', text: 'last' },
        ])
        const following = read(run)
        const request = await nextRequest(run)
        await runner.answer(run, request.id, { ok: true, message: 'Synced.' })

        const events = await following
        assert.deepEqual(texts(events), ['one', 'command', 'files', 'Synced.', 'last'])
        const [, command, files] = events
        assert.ok(command.kind === 'command' && command.command === 'npm test' && command.exitCode === 1)
        assert.equal(command.output, 'failed')
        assert.ok(files.kind === 'files')
        assert.deepEqual([files.repository, files.files], [repository, ['src/a.ts']])

        assert.ok(events.every((event, i) => event.cursor > (events[i - 1]?.cursor ?? 0)))
        assert.deepEqual(await read(run), events)
        assert.deepEqual(await read(run, events[2].cursor), events.slice(3))
        assert.deepEqual(await read(run, events[4].cursor), [])
        await refuses(read(run, -1), 'invalid')
      })

      test('long output is cut to its end', async () => {
        const output = `start${'x'.repeat(maxEventText * 3)}the end`
        const run = await work([{ do: 'run', command: 'build', exitCode: 0, output }])
        const [event] = await read(run)
        assert.ok(event.kind === 'command')
        assert.ok(event.output.length <= maxEventText)
        assert.ok(event.output.endsWith('the end'))
      })
    })

    describe('requests', () => {
      test('publishes what was allowed, once, and tells the agent only when answered', async () => {
        const run = await work([ask([first, second])])
        const request = await nextRequest(run)
        assert.ok(request.kind === 'publish')
        assert.deepEqual(request.branches.map((branch) => branch.name), [first, second])

        assert.equal(await runner.published(run, request.id), null)
        assert.equal(await setup.branch(first), null)

        const publishing = runner.publish(run, request.id, allow([first, second]))
        // Asking again while it is under way gives the same.
        const [result, again] = await Promise.all([publishing, runner.publish(run, request.id, allow([first, second]))])
        assert.deepEqual(again, result)
        assert.deepEqual(result, {
          result: 'pushed',
          branches: [
            { name: first, before: null, after: setup.commits[0], rewritten: false },
            { name: second, before: null, after: setup.commits[1], rewritten: false },
          ],
        })
        assert.equal(await setup.branch(second), setup.commits[1])

        // A second push would be refused, because the branches now exist.
        assert.deepEqual(await runner.publish(run, request.id, allow([first, second])), result)
        assert.deepEqual(await runner.published(run, request.id), result)
        assert.equal((await runner.requests(run)).length, 1)
        assert.equal((await runner.status(run)).work.state, 'running')

        await runner.answer(run, request.id, { ok: true, message: 'Published.' })
        await runner.answer(run, request.id, { ok: false, message: 'Too late.' })
        await ended(run)
        assert.deepEqual(await runner.requests(run), [])
        const events = await read(run)
        assert.deepEqual(texts(events), ['Published.'])
        assert.ok(!JSON.stringify([events, await runner.status(run)]).includes('push-token-value'))
      })

      test('moves every branch or none', async () => {
        const run = await work([ask([first, second])])
        const request = await nextRequest(run)
        await setup.moveBranch(second, setup.repository.branches[0].commit)
        const result = await runner.publish(run, request.id, allow([first, second]))
        assert.equal(result.result, 'refused')
        assert.equal(await setup.branch(first), null)
        assert.equal(await setup.branch(second), setup.repository.branches[0].commit)
      })

      test('refuses to push anything the agent did not ask for, or outside the prefix', async () => {
        const run = await work([ask(), { do: 'ask', request: { kind: 'open', repository: setup.repository.repository } }])
        const request = await nextRequest(run)
        const allowed = allow()
        const [branch] = allowed.branches
        const wrong: AllowedPush[] = [
          allow([second]),
          allow([first], [setup.commits[1]]),
          { ...allowed, repository: 'someone/else' },
          { ...allowed, branches: [{ ...branch, name: 'main' }] },
          { ...allowed, branches: [{ ...branch, name: `${prefix}-other/1-first` }] },
          { ...allowed, branches: [branch, branch] },
          { ...allowed, branches: [] },
          { ...allowed, force: true } as AllowedPush,
          ...badUrls.map((url) => ({ ...allowed, url })),
        ]
        for (const input of wrong) await refuses(runner.publish(run, request.id, input), 'invalid')
        await refuses(runner.publish(run, randomUUID(), allowed), 'not_found')
        await refuses(runner.published(run, randomUUID()), 'not_found')
        await refuses(runner.answer(run, randomUUID(), { ok: true, message: '' }), 'not_found')
        assert.equal(await setup.branch(first), null)

        // An answer closes the request, and only publish requests can be published.
        await runner.answer(run, request.id, { ok: false, message: 'No.' })
        await refuses(runner.publish(run, request.id, allowed), 'conflict')
        const open = await until('the next request', async () => (await runner.requests(run)).find(({ kind }) => kind === 'open'))
        await refuses(runner.publish(run, open.id, allowed), 'invalid')
      })

      test('a malformed request never reaches the API', async () => {
        const { request } = ask() as { request: { branches: object[] } }
        const malformed = [
          null,
          'publish',
          { kind: 'merge', repository: 'a/b' },
          { kind: 'open', repository: '../../etc' },
          { ...request, approve: true },
          { ...request, branches: [] },
          { ...request, branches: [{ ...request.branches[0], name: '--force' }] },
          { ...request, branches: [{ ...request.branches[0], commit: 'main' }] },
        ]
        const run = await work([...malformed.map((request): AgentStep => ({ do: 'ask', request })), ask()])
        const reached = await nextRequest(run)
        assert.equal(reached.kind, 'publish')
        assert.equal((await runner.requests(run)).length, 1)
        // The agent was told about each one.
        await runner.stop(run)
        assert.equal((await read(run)).length, malformed.length)
      })
    })

    describe('stopping and removing', () => {
      test('nothing starts or is published after a stop', async () => {
        const run = await work([ask()])
        const request = await nextRequest(run)
        const following = read(run)
        await runner.stop(run)
        await runner.stop(run)
        assert.deepEqual(await ended(run), { outcome: 'stopped' })
        await following

        assert.deepEqual(await runner.requests(run), [])
        await refuses(runner.publish(run, request.id, allow()), 'stopped')
        assert.equal(await runner.published(run, request.id), null)
        await refuses(runner.startStage(run, 'fetch', setup.repository), 'stopped')
        assert.equal(await setup.branch(first), null)
        assert.deepEqual(await runner.list(), [run])
      })

      test('the result of a push can still be read after a stop', async () => {
        const run = await work([ask()])
        const request = await nextRequest(run)
        const result = await runner.publish(run, request.id, allow())
        await runner.stop(run)
        assert.deepEqual(await runner.publish(run, request.id, allow()), result)
        assert.deepEqual(await runner.published(run, request.id), result)
      })

      test('stopping a finished run keeps how it ended', async () => {
        const run = await work([])
        await ended(run)
        await runner.stop(run)
        assert.deepEqual(await ended(run), { outcome: 'done' })
      })

      test('a removed run leaves nothing, and its account stays signed in', async () => {
        const account = await connect()
        const run = await work([{ do: 'hang' }], account)
        const other = await work([{ do: 'hang' }])
        await runner.remove(run)
        await runner.remove(run)
        assert.deepEqual(await runner.list(), [other])
        await refuses(runner.status(run), 'not_found')
        await refuses(runner.requests(run), 'not_found')
        await refuses(read(run), 'not_found')
        assert.equal((await runner.status(other)).work.state, 'running')
        await ended(await work([], account))
      })

      test('a start that arrives after the run was removed is refused, also after a restart', async () => {
        const account = await connect()
        const fetched = randomUUID()
        await runner.startStage(fetched, 'fetch', setup.repository)
        await ended(fetched, 'fetch')
        // Never seen here, as if its first start had been held up on the way.
        const unseen = randomUUID()
        const stopped = randomUUID()
        await runner.remove(fetched)
        await runner.remove(unseen)
        await runner.stop(stopped)
        for (const restarts of [false, true]) {
          if (restarts) runner = await setup.restart()
          for (const run of [fetched, unseen, stopped]) {
            await refuses(runner.startStage(run, 'fetch', setup.repository), 'stopped')
            await refuses(runner.startStage(run, 'work', { account, prompt: setup.prompt([]) }), 'stopped')
            await runner.remove(run)
            await refuses(runner.status(run), 'not_found')
          }
        }
        assert.deepEqual(await runner.list(), [])
        // The account is not held by any of that.
        assert.deepEqual(await ended(await work([], account)), { outcome: 'done' })
      })
    })

    test('a run survives a restart of the runner', async () => {
      const run = await work([{ do: 'say', text: 'before' }, ask(), { do: 'say', text: 'after' }])
      const request = await nextRequest(run)
      const [before] = await until('the first event', async () => {
        for await (const event of runner.events(run, 0)) return [event]
      })

      runner = await setup.restart()
      assert.deepEqual(await runner.list(), [run])
      assert.equal((await runner.status(run)).work.state, 'running')
      assert.deepEqual(await runner.requests(run), [request])
      assert.equal((await runner.publish(run, request.id, allow())).result, 'pushed')
      await runner.answer(run, request.id, { ok: true, message: 'Published.' })
      assert.deepEqual(texts(await read(run, before.cursor)), ['Published.', 'after'])
      assert.deepEqual(await ended(run), { outcome: 'done' })
    })

    test('a push is not repeated after a restart, and its result can still be read', async () => {
      const run = await work([ask()])
      const request = await nextRequest(run)
      const result = await runner.publish(run, request.id, allow())
      assert.equal(result.result, 'pushed')

      runner = await setup.restart()
      assert.deepEqual(await runner.published(run, request.id), result)
      // The branch is where the push expects it, so a runner that forgot would push again.
      const moved = setup.commits[1]
      await setup.moveBranch(first, moved)
      const again = allow()
      again.branches[0].expected = moved
      assert.deepEqual(await runner.publish(run, request.id, again), result)
      assert.equal(await setup.branch(first), moved)
      assert.deepEqual(await runner.requests(run), [request])

      // Also once the request is closed.
      await runner.answer(run, request.id, { ok: true, message: 'Published.' })
      await ended(run)
      runner = await setup.restart()
      assert.deepEqual(await runner.publish(run, request.id, again), result)
      assert.equal(await setup.branch(first), moved)
    })
  })
}
