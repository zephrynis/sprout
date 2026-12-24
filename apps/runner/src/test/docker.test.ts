import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { after, afterEach, before, describe, test } from 'node:test'
import type { DockerRunner } from '../docker/docker.ts'
import { Engine } from '../docker/engine.ts'
import { type AllowedPush, type RunId, defaultLimits, maxEventText } from '../runner.ts'
import { testRunner } from './contract.ts'
import { type World, commit, connect, createWorld, docker, ended, readAll, say, signInCode, skip, standIn, until, work } from './docker/world.ts'

describe('Docker', { skip }, () => {
  let world: World
  before(async () => {
    world = await createWorld()
  })
  after(() => world?.close())

  testRunner(
    'the Docker runner',
    async (limits) => {
      const config = { limits: { ...defaultLimits, ...limits } }
      const repository = await world.createRepository()
      const runner = await world.open(config)
      let latest = runner
      return {
        runner,
        signInCode,
        repository: repository.input,
        prompt: say,
        branch: async (name) => (await repository.branches())[name] ?? null,
        moveBranch: (name, to) => repository.set({ [name]: to }),
        commits: [commit('b'), commit('c')],
        restart: async () => {
          await latest.close()
          latest = await world.open(config)
          return latest
        },
        close: async () => {
          for (const run of await latest.list()) await latest.remove(run)
          await latest.close()
          await world.clear()
        },
      }
    },
    { patienceMs: 60_000, slowness: 15 },
  )

  describe('what only happens with containers', () => {
    let runner: DockerRunner
    afterEach(async () => {
      await runner?.close()
      await world.clear()
    })

    test('says what happened to a container that was ended from outside', async () => {
      runner = await world.open()
      const killed = await work(runner, [{ do: 'hang' }])
      const [agent] = await world.containers(killed, 'agent')
      await docker('kill', agent)
      const end = await ended(runner, killed)
      assert.ok(end.outcome === 'failed' && end.reason === 'lost')

      const gone = await work(runner, [{ do: 'hang' }])
      await docker('rm', '-f', ...(await world.containers(gone, 'agent')))
      const lost = await ended(runner, gone)
      assert.ok(lost.outcome === 'failed' && lost.reason === 'lost')
      await assert.rejects(runner.startStage(gone, 'work', { account: await connect(runner), prompt: say([]) }), { code: 'conflict' })

      const withoutTools = await work(runner, [{ do: 'hang' }])
      await docker('kill', ...(await world.containers(withoutTools, 'tools')))
      const alone = await ended(runner, withoutTools)
      assert.ok(alone.outcome === 'failed' && alone.reason === 'error', JSON.stringify(alone))
    })

    test('ends an agent that prints without end, and joins lines that Docker cut', async () => {
      runner = await world.open({ maxOutputBytes: 100_000 })
      const text = `start${'é'.repeat(20_000)}the end`
      const run = await work(runner, [
        { do: 'say', text },
        { do: 'say', text },
        { do: 'say', text },
        { do: 'say', text },
        { do: 'say', text },
        { do: 'hang' },
      ])
      const end = await ended(runner, run)
      assert.ok(end.outcome === 'failed' && end.message.includes('too much'), JSON.stringify(end))
      for await (const event of runner.events(run, 0)) {
        assert.ok(event.kind === 'message')
        assert.equal(event.text, `…${text.slice(1 - maxEventText)}`)
      }
    })

    test('ends an agent that prints without ever ending the line', async () => {
      const { programs } = world.config
      runner = await world.open({ maxOutputBytes: 2_000_000, programs: { ...programs, agent: standIn('flood') } })
      const run = await work(runner, [])
      const end = await ended(runner, run)
      assert.ok(end.outcome === 'failed' && end.message.includes('too much'), JSON.stringify(end))
      const [agent] = await world.containers(run, 'agent')
      // It ignores being asked to stop, so more than this would mean that it was given time to go on.
      const { length } = await docker('logs', agent)
      assert.ok(length > 1_900_000 && length < 20_000_000, `${length} bytes`)
    })

    test('ends a fetch when the code host sends messages without end', async () => {
      const { programs } = world.config
      runner = await world.open({ programs: { ...programs, fetch: standIn('flood') } })
      const run = randomUUID()
      await runner.startStage(run, 'fetch', (await world.createRepository()).input)
      const end = await until('the fetch to end', async () => {
        const { fetch } = await runner.status(run)
        return fetch.state === 'ended' && fetch.end
      })
      assert.ok(end.outcome === 'failed' && end.reason === 'error' && end.message.includes('too many'), JSON.stringify(end))
      const [container] = await world.containers(run, 'fetch')
      const { length } = await docker('logs', container)
      assert.ok(length > 900_000 && length < 20_000_000, `${length} bytes`)
    })

    test('clears up beside the sign-in after a run, however it ended, and before one', async () => {
      runner = await world.open()
      const account = await connect(runner)
      const volume = `${world.config.name}-account-${account}`
      const inVolume = (command: string) =>
        docker('run', '--rm', '--network', 'none', '-u', '1000:3000', '-v', `${volume}:/claude`, world.config.gatewayImage, 'sh', '-c', command)
      const leave = () => inVolume('mkdir -p /claude/projects && echo private-code > /claude/projects/record && echo {} > /claude/settings.json')
      const isClear = () => until('the volume to be clear', async () => (await inVolume('ls -A /claude')) === '.credentials.json')

      const stopped = await work(runner, [{ do: 'hang' }], account)
      await leave()
      await runner.stop(stopped)
      await isClear()

      const killed = await work(runner, [{ do: 'hang' }], account)
      await leave()
      await docker('kill', ...(await world.containers(killed, 'agent')))
      await isClear()

      // It ends while there is no runner to see it.
      const unseen = await work(runner, [{ do: 'hang' }], account)
      await leave()
      await runner.close()
      await docker('kill', ...(await world.containers(unseen, 'agent')))
      runner = await world.open()
      await isClear()

      // Nothing starts beside what could not be cleared.
      await leave()
      await runner.close()
      const { programs } = world.config
      runner = await world.open({ programs: { ...programs, clear: standIn('accountBroken') } })
      await assert.rejects(work(runner, [], account), /clear container/)
      await runner.close()
      runner = await world.open()
      const next = await work(runner, [{ do: 'hang' }], account)
      assert.equal(await inVolume('ls -A /claude'), '.credentials.json')
      await runner.stop(next)
    })

    test('says that a run is lost if all its containers ended while there was no runner, as after a restart of the host', async () => {
      runner = await world.open()
      const account = await connect(runner)
      const run = await work(runner, [{ do: 'say', text: 'before' }, { do: 'hang' }], account)
      await until('the first event', async () => (await readAll(runner, run, { follow: false })).length > 0)
      await runner.close()
      await docker('kill', ...(await docker('ps', '-q', '--filter', `label=sprout.run=${run}`)).split('\n'))
      runner = await world.open()
      const end = await ended(runner, run)
      assert.ok(end.outcome === 'failed' && end.reason === 'lost', JSON.stringify(end))
      // What it said is still there, its network is not, and the account is free.
      assert.deepEqual((await readAll(runner, run)).map((event) => event.kind === 'message' && event.text), ['before'])
      await until('the network to go', async () => (await docker('network', 'ls', '-q', '--filter', `label=sprout.run=${run}`)) === '')
      await ended(runner, await work(runner, [], account))
    })

    test('ends a sign-in that prints without end', async () => {
      const { programs } = world.config
      const flood = standIn('flood')
      runner = await world.open({ programs: { ...programs, signIn: { subscription: flood, console: flood } } })
      const account = randomUUID()
      const id = await runner.startSignIn(account, 'subscription')
      const status = await until('the end', async () => {
        const now = await runner.signIn(id)
        return now.state !== 'waiting' && now
      })
      assert.equal(status.state, 'failed')
      assert.ok(status.output.length <= 20_000)
      const container = await docker('ps', '-aq', '--filter', `label=sprout.sign-in=${id}`, '--filter', 'label=sprout.kind=signIn')
      assert.equal(await until('the container to end', async () => (await docker('inspect', '-f', '{{.State.Running}}', container)) === 'false'), true)
      const { length } = await docker('logs', container)
      assert.ok(length > 900_000 && length < 20_000_000, `${length} bytes`)
      // The account is free again.
      await runner.cancelSignIn(await runner.startSignIn(account, 'subscription'))
    })

    const signInWith = (name: string) => {
      const program = standIn(name)
      return { ...world.config.programs, signIn: { subscription: program, console: program } }
    }
    const over = (id: string) =>
      until('the end', async () => {
        const now = await runner.signIn(id)
        return now.state !== 'waiting' && now
      })

    test('finds a sign-in that was saved before the attempt failed, was cancelled or ran out of time', async () => {
      const programs = signInWith('signInSaved')
      for (const how of ['fail', 'cancel', 'time out']) {
        runner = await world.open({ programs, limits: { ...defaultLimits, signInMs: how === 'time out' ? 8000 : 600_000 } })
        const account = randomUUID()
        const id = await runner.startSignIn(account, 'subscription')
        await runner.enterCode(id, how)
        await until('the sign-in to be saved', async () => (await runner.signIn(id)).output.includes('Saved.'))
        if (how === 'cancel') await runner.cancelSignIn(id)
        const status = await over(id)
        assert.equal(status.state, 'done', how)
        assert.deepEqual(await runner.account(account), { kind: 'dummy', expiresAt: null })
        assert.match((await runner.removeAccount(account)).output, /Signed out/)
        assert.equal(await runner.account(account), null)
        assert.equal(await docker('volume', 'ls', '-q', '--filter', `name=${account}`), '')
        await runner.close()
      }
    })

    test('does not report the end of an attempt before the program can no longer save a sign-in', async () => {
      runner = await world.open({ programs: signInWith('signInLate') })
      const id = await runner.startSignIn(randomUUID(), 'subscription')
      await until('the address', async () => (await runner.signIn(id)).output.includes('https://'))
      const cancelling = runner.cancelSignIn(id)
      assert.equal((await over(id)).state, 'done')
      await cancelling
    })

    test('says so if it cannot tell whether a sign-in succeeded, and asks again', async () => {
      const { programs } = world.config
      runner = await world.open({ programs: { ...programs, account: standIn('accountBroken') } })
      const account = randomUUID()
      const id = await runner.startSignIn(account, 'subscription')
      await runner.enterCode(id, signInCode)
      assert.equal((await over(id)).state, 'unknown')
      assert.equal((await runner.signIn(id)).state, 'unknown')
      await assert.rejects(runner.account(account))
      await runner.close()
      runner = await world.open()
      assert.equal((await runner.signIn(id)).state, 'done')
    })

    test('does not report a sign-in from memory once it is removed', async () => {
      runner = await world.open()
      const account = randomUUID()
      const id = await runner.startSignIn(account, 'subscription')
      await runner.enterCode(id, signInCode)
      assert.equal((await over(id)).state, 'done')
      // The question comes while the account is being removed, and is answered after that.
      const removing = runner.removeAccount(account)
      await assert.rejects(runner.signIn(id))
      await removing
    })

    test('does not report a sign-in from memory if removing it fails halfway', async () => {
      runner = await world.open({ programs: signInWith('signInSaved') })
      const account = randomUUID()
      const id = await runner.startSignIn(account, 'subscription')
      await runner.enterCode(id, 'cancel')
      await until('the sign-in to be saved', async () => (await runner.signIn(id)).output.includes('Saved.'))
      await runner.cancelSignIn(id)
      assert.equal((await over(id)).state, 'done')
      // Docker fails once the container is gone, when the note of how it ended is to go too.
      const { removeVolume } = Engine.prototype
      Engine.prototype.removeVolume = async function (name) {
        if (name.includes('-note-end-')) throw new Error('Docker has a bad moment.')
        return removeVolume.call(this, name)
      }
      try {
        const removing = assert.rejects(runner.removeAccount(account), /bad moment/)
        // Asked while the container is still there, and answered after the failure.
        await assert.rejects(runner.signIn(id), { code: 'not_found' })
        await removing
      } finally {
        Engine.prototype.removeVolume = removeVolume
      }
      assert.equal(await docker('ps', '-aq', '--filter', `label=sprout.sign-in=${id}`), '')
      assert.match((await runner.removeAccount(account)).output, /Signed out/)
      assert.equal(await runner.account(account), null)
    })

    test('deletes a sign-in even if the program cannot sign out', async () => {
      runner = await world.open()
      const account = await connect(runner)
      await runner.close()
      const { programs } = world.config
      runner = await world.open({ programs: { ...programs, signOut: { ...programs.signOut, image: 'sprout-agents-missing:test' } } })
      assert.match((await runner.removeAccount(account)).output, /could not sign out/)
      assert.equal(await docker('volume', 'ls', '-q', '--filter', `name=${account}`), '')
      assert.equal(await docker('ps', '-aq', '--filter', `label=sprout.account=${account}`), '')
    })

    test('uses no outer network that it did not make or that does not keep gateways apart', async () => {
      const name = `${world.config.name}-x`
      const outer = `${name}-outer`
      const mine = ['--label', `sprout.agents=${name}`]
      const apart = ['-o', 'com.docker.network.bridge.enable_icc=false']
      const open = '-o com.docker.network.bridge.gateway_mode_ipv4=nat-unprotected'.split(' ')
      runner = await world.open({ name })
      try {
        assert.deepEqual(await runner.check(), { ready: true, problems: [] })
        const own = await world.engine.network(outer)
        assert.equal(own.Options?.['com.docker.network.bridge.enable_icc'], 'false')

        const wrong: [string, string[]][] = [
          ['was not made by this runner', apart],
          ['was not made by this runner', ['--label', 'sprout.agents=another', ...apart]],
          ['lets containers reach each other', mine],
          ['lets others reach its containers', [...mine, ...apart, ...open]],
          ['has no way out', [...mine, ...apart, '--internal']],
        ]
        for (const [problem, options] of wrong) {
          await docker('network', 'rm', outer)
          await docker('network', 'create', ...options, outer)
          // Also while the last check, which found nothing, still counts.
          await assert.rejects(runner.startSignIn(randomUUID(), 'subscription'), { code: 'not_ready' })
          const { ready, problems } = await runner.check()
          assert.equal(ready, false)
          assert.equal(problems.length, 1)
          assert.ok(problems[0].includes(problem), problems[0])
          await assert.rejects(runner.startSignIn(randomUUID(), 'subscription'), { code: 'not_ready' })
          assert.equal(await docker('ps', '-aq', '--filter', `label=sprout.agents=${name}`), '')
          // Make the next one start from a check that passed.
          await docker('network', 'rm', outer)
          assert.deepEqual(await runner.check(), { ready: true, problems: [] })
        }
      } finally {
        await runner.close()
        await world.clear(name)
        await docker('network', 'rm', outer).catch(() => {})
      }
    })

    test('enforces the limits of a run that an earlier runner started', async () => {
      runner = await world.open()
      const run = await work(runner, [{ do: 'hang' }])
      await runner.close()
      runner = await world.open({ limits: { ...defaultLimits, totalMs: 1000 } })
      assert.deepEqual(await ended(runner, run), { outcome: 'timed_out', limit: 'total' })
    })

    test('a slow fetch takes its time from the work, also when the runner restarts during each', async () => {
      const totalMs = 36_000
      const changes = { programs: { ...world.config.programs, fetch: standIn('fetchSlow') }, limits: { ...defaultLimits, totalMs } }
      runner = await world.open(changes)
      const account = await connect(runner)
      const { input } = await world.createRepository()
      const fetched = (run: string) =>
        until('the fetch to end', async () => {
          const { fetch } = await runner.status(run)
          return fetch.state === 'ended' && fetch
        })
      const restart = async () => {
        await runner.close()
        runner = await world.open(changes)
      }

      const run = randomUUID()
      await runner.startStage(run, 'fetch', { ...input, token: '18000' })
      await restart()
      const fetch = await fetched(run)
      assert.deepEqual(fetch.end, { outcome: 'done' })
      await runner.startStage(run, 'work', { account, prompt: say([{ do: 'hang' }]) })
      await restart()
      assert.deepEqual(await ended(runner, run), { outcome: 'timed_out', limit: 'total' })
      const { work: worked } = await runner.status(run)
      assert.ok(worked.state === 'ended')
      const took = Date.parse(worked.endedAt) - Date.parse(fetch.startedAt)
      assert.ok(took < totalMs + 9000, `${took} ms`)

      // One that never ends is ended itself, and nothing can follow it.
      const endless = randomUUID()
      await runner.startStage(endless, 'fetch', { ...input, token: '3600000' })
      await restart()
      assert.deepEqual((await fetched(endless)).end, { outcome: 'timed_out', limit: 'total' })
      await assert.rejects(runner.startStage(endless, 'work', { account, prompt: say([]) }), { code: 'timed_out' })
    })

    /** Lets the runner's calls to Docker take longer, until what this returns is called. */
    function interfere(changes: Partial<Pick<Engine, 'attach' | 'createContainer' | 'startContainer'>>) {
      const { attach, createContainer, startContainer } = Engine.prototype
      Object.assign(Engine.prototype, changes)
      return () => void Object.assign(Engine.prototype, { attach, createContainer, startContainer })
    }

    test('starts nothing and hands over no input if the time ends while a stage is being set up', async () => {
      const totalMs = 20_000
      runner = await world.open({ limits: { ...defaultLimits, totalMs } })
      const { input } = await world.createRepository()
      const { attach, createContainer, startContainer } = Engine.prototype
      const cases = [
        // What has to be done before, the container itself, and Docker taking its time to start it.
        { stage: 'work', slow: 'clear', starts: false },
        { stage: 'work', slow: 'tools', starts: false },
        { stage: 'work', slow: 'agent', starts: false },
        { stage: 'work', slow: 'agent', starts: true },
        { stage: 'fetch', slow: 'gateway', starts: false },
        { stage: 'fetch', slow: 'fetch', starts: false },
        { stage: 'fetch', slow: 'fetch', starts: true },
      ] as const
      for (const { stage, slow, starts } of cases) {
        const what = `${stage}, slow ${slow}, ${starts ? 'after' : 'before'} the start`
        const account = await connect(runner)
        const run = randomUUID()
        await runner.startStage(run, 'fetch', input)
        const { startedAt } = await until('the fetch', async () => {
          const { fetch } = await runner.status(run)
          return fetch.state === 'ended' && fetch
        })
        const kinds = new Map<string, string>()
        const started: string[] = []
        const given: string[] = []
        // The run began before its first container did, so by then its time is over.
        const late = () => new Promise((resolve) => setTimeout(resolve, Date.parse(startedAt) + totalMs + 100 - Date.now()))
        const restore = interfere({
          async createContainer(name, spec) {
            const id = await createContainer.call(this, name, spec)
            const kind = (spec as { Labels: Record<string, string> }).Labels['sprout.kind']
            kinds.set(id, kind)
            if (kind === slow && !starts) await late()
            return id
          },
          async startContainer(id) {
            await startContainer.call(this, id)
            started.push(kinds.get(id)!)
            if (kinds.get(id) === slow && starts) await late()
          },
          // Its end without a value is Node's own, when the other side has closed.
          async attach(id) {
            const stream = await attach.call(this, id)
            const write = stream.write
            stream.write = function (this: typeof stream, ...values: unknown[]) {
              if (values[0] !== undefined) given.push(kinds.get(id)!)
              return (write as (...all: unknown[]) => boolean).apply(this, values)
            } as typeof write
            const end = stream.end
            stream.end = function (this: typeof stream, ...values: unknown[]) {
              if (values[0] !== undefined) given.push(kinds.get(id)!)
              return (end as (...all: unknown[]) => typeof stream).apply(this, values)
            } as typeof end
            return stream
          },
        })
        try {
          const start = stage === 'fetch' ? runner.startStage(run, 'fetch', input) : runner.startStage(run, 'work', { account, prompt: say([]) })
          await assert.rejects(start, { code: 'timed_out' }, what)
        } finally {
          restore()
        }
        const main = stage === 'fetch' ? 'fetch' : 'agent'
        assert.ok([...kinds.values()].includes(slow), what)
        assert.equal(started.includes(main), starts, what)
        assert.ok(!given.includes(main), what)
        // It is as if this start had never been tried, and the account is free.
        const status = await runner.status(run)
        assert.equal(status.work.state, 'not_started', what)
        assert.ok(status.fetch.state === 'ended' && status.fetch.startedAt === startedAt, what)
        for (const kind of ['agent', 'tools', 'gateway']) assert.deepEqual(await world.containers(run, kind), [], what)
        assert.equal(await docker('network', 'ls', '-q', '--filter', `label=sprout.run=${run}`), '', what)
        assert.notEqual(await runner.account(account), null)
        await runner.remove(run)
      }
    })

    test('a stop counts for a run whose first stage is still being set up', async () => {
      runner = await world.open()
      const account = await connect(runner)
      const { createContainer } = Engine.prototype
      let release = () => {}
      const held = new Promise<void>((resolve) => (release = resolve))
      let arrived = () => {}
      const isThere = new Promise<void>((resolve) => (arrived = resolve))
      const restore = interfere({
        async createContainer(name, spec) {
          if ((spec as { Labels: Record<string, string> }).Labels['sprout.kind'] === 'clear') {
            arrived()
            await held
          }
          return createContainer.call(this, name, spec)
        },
      })
      const run = randomUUID()
      try {
        const starting = runner.startStage(run, 'work', { account, prompt: say([{ do: 'hang' }]) })
        await isThere
        // Nothing of the run exists yet.
        assert.deepEqual(await runner.list(), [])
        const stopping = runner.stop(run)
        release()
        await starting
        await stopping
      } finally {
        release()
        restore()
      }
      assert.deepEqual(await ended(runner, run), { outcome: 'stopped' })
    })

    test('passes on an answer that was given while the gateway could not hear it', async () => {
      runner = await world.open()
      const run = await work(runner, [{ do: 'ask', request: { kind: 'open', repository: 'acme/app' } }])
      const [request] = await until('the request', async () => {
        const found = await runner.requests(run)
        return found.length > 0 && found
      })
      await runner.close()
      // As if the runner had stopped between remembering the answer and passing it on.
      const { name } = world.config
      const labels = { 'sprout.kind': 'note', 'sprout.run': run, 'sprout.request': request.id }
      const value = JSON.stringify({ ok: true, message: 'Opened.' })
      await world.engine.createVolume(`${name}-note-answer-${request.id}`, { 'sprout.agents': name, ...labels, 'sprout.value': value })
      runner = await world.open()
      assert.deepEqual(await ended(runner, run), { outcome: 'done' })
    })

    describe('publishing', () => {
      const name = 'sprout/spr-1-abcd/1-first'
      let repository: Awaited<ReturnType<World['createRepository']>>
      const allowed = (): AllowedPush => ({
        ...{ repository: 'acme/app', url: repository.input.url, prefix: 'sprout/spr-1-abcd', startingBranch: 'main', startingCommit: commit('a') },
        ...{ committerEmail: 'ada@example.com', allowWorkflowChanges: false, token: 'push-token-value' },
        branches: [{ name, commit: commit('b'), expected: null, mayRewrite: true }],
      })
      const branch = async () => (await repository.branches())[name] ?? null
      const isRunning = async (run: RunId, kind: string) => {
        const [id] = await world.containers(run, kind)
        return Boolean(id) && (await docker('inspect', '-f', '{{.State.Running}}', id)) === 'true'
      }

      /** With `stuck` in the place of one of the programs. */
      async function ask(changes: Parameters<World['open']>[0], stuck?: 'check' | 'push') {
        const { programs } = world.config
        runner = await world.open({ ...changes, ...(stuck && { programs: { ...programs, [stuck]: standIn('stuck') } }) })
        repository = await world.createRepository()
        const branches = [{ name, commit: commit('b'), title: 'x', description: '' }]
        const run = await work(runner, [{ do: 'ask', request: { kind: 'publish', repository: 'acme/app', branches } }, { do: 'hang' }])
        const [{ id }] = await until('the request', async () => {
          const found = await runner.requests(run)
          return found.length > 0 && found
        })
        return { run, id }
      }

      test('ends a check that hangs, which is a refusal, and sends nothing', async () => {
        const { run, id } = await ask({ checkMs: 3000 }, 'check')
        const result = await runner.publish(run, id, allowed())
        assert.ok(result.result === 'refused' && result.reason.includes('took too long'), JSON.stringify(result))
        assert.equal(await isRunning(run, 'check'), false)
        assert.deepEqual(await world.containers(run, 'push'), [])
        assert.deepEqual(await runner.published(run, id), result)
        assert.equal(await branch(), null)
        // The run itself goes on.
        assert.equal((await runner.status(run)).work.state, 'running')
      })

      test('ends a push that hangs, and does not know how that went', async () => {
        const { run, id } = await ask({ pushMs: 3000 }, 'push')
        assert.deepEqual(await runner.publish(run, id, allowed()), { result: 'unknown' })
        assert.equal(await isRunning(run, 'push'), false)
        // Never a second one, not even if the container is gone or another runner is asked.
        await docker('rm', '-f', ...(await world.containers(run, 'push')))
        await runner.close()
        runner = await world.open()
        assert.deepEqual(await runner.publish(run, id, allowed()), { result: 'unknown' })
        assert.deepEqual(await runner.published(run, id), { result: 'unknown' })
        assert.deepEqual(await world.containers(run, 'push'), [])
      })

      test('a stop gets through during a check, and nothing is pushed after it', async () => {
        const { run, id } = await ask({}, 'check')
        const publishing = runner.publish(run, id, allowed())
        await until('the check', () => isRunning(run, 'check'))
        await runner.stop(run)
        assert.equal((await publishing).result, 'refused')
        assert.equal((await runner.published(run, id))?.result, 'refused')
        assert.equal(await isRunning(run, 'check'), false)
        assert.deepEqual(await world.containers(run, 'push'), [])
      })

      test('goes on after a restart in the middle of a check, whose limit still holds', async () => {
        const { run, id } = await ask({}, 'check')
        const publishing = assert.rejects(runner.publish(run, id, allowed()), { code: 'not_ready' })
        await until('the check', () => isRunning(run, 'check'))
        await runner.close()
        await publishing
        runner = await world.open({ checkMs: 1000 })
        const result = await runner.published(run, id)
        assert.ok(result?.result === 'refused', JSON.stringify(result))
      })

      test('a check counts only for the rules it went by', async () => {
        const { run, id } = await ask({})
        const { createContainer } = Engine.prototype
        const checks: string[] = []
        Engine.prototype.createContainer = async function (container, spec) {
          const kind = (spec as { Labels: Record<string, string> }).Labels['sprout.kind']
          if (kind === 'check') checks.push(container)
          // The commits pass, but at first nothing can be pushed.
          if (kind === 'push' && checks.length < 2) throw new Error('Docker has a bad moment.')
          return createContainer.call(this, container, spec)
        }
        try {
          await assert.rejects(runner.publish(run, id, allowed()), /bad moment/)
          assert.equal(await runner.published(run, id), null)
          // The same rules need no second check.
          await assert.rejects(runner.publish(run, id, allowed()), /bad moment/)
          assert.equal(checks.length, 1)
          assert.equal((await runner.publish(run, id, { ...allowed(), allowWorkflowChanges: true })).result, 'pushed')
          assert.equal(checks.length, 2)
          assert.equal(await branch(), commit('b'))
        } finally {
          Engine.prototype.createContainer = createContainer
        }
      })
    })

    test('takes away what was half set up when an earlier runner stopped', async () => {
      const { name } = world.config
      const labels = ['--label', `sprout.agents=${name}`, '--label', 'sprout.cell=half']
      await docker('network', 'create', ...labels, `${name}-half`)
      await docker('create', ...labels, '--label', 'sprout.kind=fetch', '--network', `${name}-half`, world.config.gatewayImage)
      runner = await world.open()
      assert.equal(await docker('ps', '-aq', '--filter', 'label=sprout.cell=half'), '')
      assert.equal(await docker('network', 'ls', '-q', '--filter', 'label=sprout.cell=half'), '')
    })

    test('a removed account leaves no sign-in, also while an ended run still holds the volume', async () => {
      runner = await world.open()
      const account = await connect(runner)
      const run = await work(runner, [], account)
      await ended(runner, run)
      const volume = `${world.config.name}-account-${account}`
      await runner.removeAccount(account)
      const list = await docker('run', '--rm', '-u', '1000', '-v', `${volume}:/claude`, world.config.gatewayImage, 'ls', '-A', '/claude')
      assert.equal(list, '')
      await assert.rejects(runner.startStage(randomUUID(), 'work', { account, prompt: say([]) }), { code: 'not_found' })
      await runner.remove(run)
      assert.equal(await docker('volume', 'ls', '-q', '--filter', `name=${account}`), '')
    })

    test('a removed run leaves nothing but the note that it was stopped', async () => {
      runner = await world.open()
      const run = await work(runner, [{ do: 'hang' }])
      await runner.startStage(run, 'fetch', (await world.createRepository()).input)
      await runner.remove(run)
      const filter = ['--filter', `label=sprout.run=${run}`]
      assert.equal(await docker('ps', '-aq', ...filter), '')
      assert.equal(await docker('network', 'ls', '-q', ...filter), '')
      assert.equal(await docker('volume', 'ls', '-q', ...filter), `${world.config.name}-note-stop-${run}`)
    })

    test('nothing starts if an image is missing or Docker is not there', async () => {
      runner = await world.open({ gatewayImage: 'sprout-agents-missing:test' })
      const { ready, problems } = await runner.check()
      assert.deepEqual([ready, problems], [false, ['The image sprout-agents-missing:test is missing.']])
      await assert.rejects(runner.startSignIn(randomUUID(), 'subscription'), { code: 'not_ready' })
      assert.equal(await docker('volume', 'ls', '-q', '--filter', `label=sprout.agents=${world.config.name}`), '')
    })
  })
})
