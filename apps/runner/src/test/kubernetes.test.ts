import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { after, afterEach, before, describe, test } from 'node:test'
import type { AgentStep } from '../fake.ts'
import type { KubernetesRunner } from '../kubernetes/kubernetes.ts'
import { type AllowedPush, defaultLimits, maxEventText } from '../runner.ts'
import { testRunner } from './contract.ts'
import { crash } from './kubernetes/crash.ts'
import { type World, commit, connect, createWorld, ended, say, signInCode, skip, until, work } from './kubernetes/world.ts'

describe('Kubernetes', { skip }, () => {
  let world: World
  before(async () => {
    world = await createWorld()
  })
  after(() => world?.close())

  testRunner(
    'the Kubernetes runner',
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
          assert.deepEqual(await latest.list(), [])
          await latest.close()
          await world.clear()
        },
      }
    },
    // The time of a run includes starting its pods. Each waits some seconds for its limits, and a new
    // runner first tests the cluster, which takes about half a minute.
    { patienceMs: 120_000, slowness: 100 },
  )

  describe('what only happens in a cluster', () => {
    let runner: KubernetesRunner
    afterEach(async () => {
      await runner?.close()
      await world.clear()
    })

    const remove = (pod: string) => world.inside(['delete', 'pod', pod, '--grace-period=1'])
    const branch = { name: 'sprout/spr-1-abcd/1-first', commit: commit('b') }
    const ask: AgentStep = {
      do: 'ask',
      request: { kind: 'publish', repository: 'acme/app', branches: [{ ...branch, title: 'x', description: '' }] },
    }
    const allow = (url: string): AllowedPush => ({
      repository: 'acme/app',
      url,
      prefix: 'sprout/spr-1-abcd',
      branches: [{ ...branch, expected: null, mayRewrite: true }],
      startingBranch: 'main',
      startingCommit: commit('a'),
      committerEmail: 'ada@example.com',
      allowWorkflowChanges: false,
      token: 'push-token-value',
    })
    const nextRequest = (run: string) => until('the request', async () => (await runner.requests(run))[0])

    test('says what happened to a run whose pods were deleted', async () => {
      runner = await world.open()
      const gone = await work(runner, [{ do: 'hang' }])
      await remove((await world.pods(gone, 'agent'))[0])
      const lost = await ended(runner, gone)
      assert.ok(lost.outcome === 'failed' && lost.reason === 'lost', JSON.stringify(lost))
      await assert.rejects(runner.startStage(gone, 'work', { account: await connect(runner), prompt: say([]) }), { code: 'conflict' })

      const withoutTools = await work(runner, [{ do: 'hang' }])
      await remove((await world.pods(withoutTools, 'tools'))[0])
      const alone = await ended(runner, withoutTools)
      assert.ok(alone.outcome === 'failed' && alone.reason === 'error', JSON.stringify(alone))
    })

    test('still knows how work ended and what was pushed once the pods are gone, and pushes nothing again', async () => {
      runner = await world.open()
      const repository = await world.createRepository()
      const run = await work(runner, [ask])
      const { id } = await nextRequest(run)
      const result = await runner.publish(run, id, allow(repository.input.url))
      assert.equal(result.result, 'pushed')
      await runner.answer(run, id, { ok: true, message: 'Published.' })
      assert.deepEqual(await ended(runner, run), { outcome: 'done' })
      await until('the watch to finish', async () => (await world.pods(run, 'tools')).length === 0)

      for (const kind of ['push', 'agent', 'gateway']) for (const pod of await world.pods(run, kind)) await remove(pod)
      await runner.close()
      runner = await world.open()
      assert.deepEqual(await ended(runner, run), { outcome: 'done' })
      await repository.set({ [branch.name]: commit('c') })
      const again = allow(repository.input.url)
      again.branches[0].expected = commit('c')
      assert.deepEqual(await runner.publish(run, id, again), result)
      assert.equal((await repository.branches())[branch.name], commit('c'))
    })

    test('does not push again if the pod was lost before it could say how it went', async () => {
      const { programs } = world.config
      // It gets the token and never ends.
      runner = await world.open({ programs: { ...programs, push: world.standIn('signInLate') } })
      const repository = await world.createRepository()
      const run = await work(runner, [ask])
      const { id } = await nextRequest(run)
      const publishing = runner.publish(run, id, allow(repository.input.url))
      const pod = await until('the push', async () => (await world.pods(run, 'push'))[0])
      await world.inside(['wait', `pod/${pod}`, '--for=condition=Ready', '--timeout=60s'])
      await remove(pod)
      assert.deepEqual(await publishing, { result: 'unknown' })
      await runner.close()
      runner = await world.open()
      assert.deepEqual(await runner.publish(run, id, allow(repository.input.url)), { result: 'unknown' })
      assert.deepEqual(await world.pods(run, 'push'), [])
      assert.equal((await repository.branches())[branch.name], undefined)
    })

    test('ends an agent that prints without end', async () => {
      const { programs } = world.config
      runner = await world.open({ maxOutputBytes: 2_000_000, programs: { ...programs, agent: world.standIn('flood') } })
      const end = await ended(runner, await work(runner, []))
      assert.ok(end.outcome === 'failed' && end.message.includes('too much'), JSON.stringify(end))
    })

    test('joins long lines that were kept in pieces', async () => {
      runner = await world.open()
      const text = `start${'é'.repeat(20_000)}the end`
      const run = await work(runner, [
        { do: 'say', text },
        { do: 'say', text },
      ])
      await ended(runner, run)
      const found: string[] = []
      for await (const event of runner.events(run, 0)) if (event.kind === 'message') found.push(event.text)
      const cut = `…${text.slice(1 - maxEventText)}`
      assert.deepEqual(found, [cut, cut])
    })

    test('finds a sign-in that was saved before or while the attempt was cancelled', async () => {
      const { programs } = world.config
      for (const name of ['signInSaved', 'signInLate']) {
        const program = world.standIn(name)
        runner = await world.open({ programs: { ...programs, signIn: { subscription: program, console: program } } })
        const account = randomUUID()
        const id = await runner.startSignIn(account, 'subscription')
        await until('the address', async () => (await runner.signIn(id)).output.includes('https://'))
        if (name === 'signInSaved') {
          await runner.enterCode(id, 'hang')
          await until('the sign-in to be saved', async () => (await runner.signIn(id)).output.includes('Saved.'))
        }
        await runner.cancelSignIn(id)
        assert.equal((await runner.signIn(id)).state, 'done', name)
        await runner.close()
      }
    })

    test('a removed account leaves no sign-in, also while an ended run still holds the volume, and can come back', async () => {
      runner = await world.open()
      const account = await connect(runner)
      const run = await work(runner, [], account)
      await ended(runner, run)
      const claim = `pvc/${world.config.name}-account-${account}`
      assert.match((await runner.removeAccount(account)).output, /Signed out/)
      assert.equal(await runner.account(account), null)
      await assert.rejects(work(runner, [], account), { code: 'not_found' })
      await runner.remove(run)
      assert.equal(await world.inside(['get', claim, '--ignore-not-found', '-o', 'name']), '')

      const id = await runner.startSignIn(account, 'subscription')
      await runner.cancelSignIn(id)
      // The volume is a new one, or was emptied: nobody is signed in.
      assert.equal((await runner.signIn(id)).state, 'cancelled')
    })

    test('a removed run leaves nothing behind', async () => {
      runner = await world.open()
      const run = await work(runner, [{ do: 'hang' }])
      await runner.startStage(run, 'fetch', (await world.createRepository()).input)
      assert.ok((await world.left({ 'sprout.run': run })).length > 5)
      await runner.remove(run)
      assert.deepEqual(await world.left({ 'sprout.run': run }), [])
    })

    test('passes on an answer that was given while the gateway could not hear it', async () => {
      runner = await world.open()
      const run = await work(runner, [{ do: 'ask', request: { kind: 'open', repository: 'acme/app' } }])
      const { id } = await nextRequest(run)
      await runner.close()
      // As if the runner had stopped between remembering the answer and passing it on.
      const labels = { 'sprout.agents': world.config.name, 'sprout.kind': 'note', 'sprout.run': run, 'sprout.request': id }
      const metadata = { name: `${world.config.name}-note-answer-${id}`, labels }
      const data = { value: JSON.stringify({ ok: true, message: 'Opened.' }) }
      await world.inside(['create', '-f', '-'], JSON.stringify({ apiVersion: 'v1', kind: 'ConfigMap', metadata, data }))
      runner = await world.open()
      assert.deepEqual(await ended(runner, run), { outcome: 'done' })
    })

    test('enforces the limits of a run that an earlier runner started, and the cluster does without one', async () => {
      runner = await world.open()
      const run = await work(runner, [{ do: 'hang' }])
      for (const kind of ['agent', 'tools', 'gateway']) {
        const [pod] = await world.pods(run, kind)
        const deadline = Number(await world.inside(['get', 'pod', pod, '-o', 'jsonpath={.spec.activeDeadlineSeconds}']))
        assert.ok(deadline > defaultLimits.totalMs / 1000 && deadline < defaultLimits.totalMs / 1000 + 1000, `${kind}: ${deadline}`)
      }
      await runner.close()
      runner = await world.open({ limits: { ...defaultLimits, totalMs: 1000 } })
      assert.deepEqual(await ended(runner, run), { outcome: 'timed_out', limit: 'total' })
    })

    test('the cluster itself ends a run that is over its time while there is no runner', async () => {
      runner = await world.open()
      const run = await work(runner, [{ do: 'hang' }])
      const [agent] = await world.pods(run, 'agent')
      await runner.close()
      // The runner gave it a deadline, as the test above shows. This only brings that forward.
      await world.inside(['patch', 'pod', agent, '-p', '{"spec":{"activeDeadlineSeconds":5}}'])
      await world.inside(['wait', `pod/${agent}`, '--for=jsonpath={.status.reason}=DeadlineExceeded', '--timeout=60s'])
      assert.equal(await world.inside(['get', 'pod', agent, '-o', 'jsonpath={.status.phase}']), 'Failed')
      runner = await world.open()
      assert.deepEqual(await ended(runner, run), { outcome: 'timed_out', limit: 'total' })
    })

    describe('a runner that is killed', () => {
      const secrets = () => world.inside(['get', 'secrets', '-l', `sprout.agents=${world.config.name}`, '-o', 'name'])
      const noSecrets = () => until('the Secrets to be gone', async () => (await secrets()) === '')

      test('leaves no Secret for longer than until the next one, whatever it was for', async () => {
        runner = await world.open()
        const repository = await world.createRepository()
        const account = await connect(runner)
        const run = randomUUID()

        let killed = crash('before', 'delete', 'secrets', /-fetch-/)
        void runner.startStage(run, 'fetch', repository.input)
        await killed
        assert.match(await secrets(), /-fetch-/)
        runner = await world.open()
        await noSecrets()
        await until('the fetch', async () => (await runner.status(run)).fetch.state === 'ended')

        killed = crash('before', 'delete', 'secrets', /-agent-/)
        void runner.startStage(run, 'work', { account, prompt: say([ask]) })
        await killed
        assert.match(await secrets(), /-agent-/)
        runner = await world.open()
        await noSecrets()
        const { id } = await nextRequest(run)

        killed = crash('before', 'delete', 'secrets', /-push-/)
        void runner.publish(run, id, allow(repository.input.url))
        await killed
        assert.match(await secrets(), /-push-/)
        runner = await world.open()
        await noSecrets()
        // It had started, so it goes on, and is not done again.
        assert.equal((await runner.publish(run, id, allow(repository.input.url))).result, 'pushed')
        await runner.stop(run)
      })

      test('between the two volumes of a run leaves one that can still fetch and work', async () => {
        runner = await world.open()
        const repository = await world.createRepository()
        const account = await connect(runner)
        const run = randomUUID()
        const killed = crash('before', 'create', 'persistentvolumeclaims', /-clean-/)
        void runner.startStage(run, 'fetch', repository.input)
        await killed
        assert.deepEqual((await world.left({ 'sprout.run': run })), [`persistentvolumeclaim/${world.config.name}-work-${run}`])
        runner = await world.open()
        assert.deepEqual(await runner.list(), [run])
        assert.deepEqual(await runner.status(run), { fetch: { state: 'not_started' }, work: { state: 'not_started' } })
        await runner.startStage(run, 'fetch', repository.input)
        await until('the fetch', async () => {
          const { fetch } = await runner.status(run)
          return fetch.state === 'ended' && fetch.end.outcome === 'done'
        })
        await runner.startStage(run, 'work', { account, prompt: say([]) })
        assert.deepEqual(await ended(runner, run), { outcome: 'done' })
      })

      test('before the agent got its prompt leaves a run that has not worked', async () => {
        runner = await world.open()
        const account = await connect(runner)
        const run = randomUUID()
        const start = () => runner.startStage(run, 'work', { account, prompt: say([]) })
        // Without the Secret, and with one while the pod still waits for its limits.
        for (const [when, letOut] of [['before', false], ['after', true]] as const) {
          const shut = letOut ? await world.letOut('agent') : null
          const killed = crash(when, 'create', 'secrets', /-agent-/)
          void start()
          await killed
          assert.equal((await secrets()) !== '', letOut)
          runner = await world.open()
          assert.deepEqual((await runner.status(run)).work, { state: 'not_started' })
          await noSecrets()
          assert.deepEqual(await world.pods(run, 'agent'), [])
          await shut?.()
        }
        await start()
        assert.deepEqual(await ended(runner, run), { outcome: 'done' })
      })

      test('before a push got its token leaves a request that can still be published', async () => {
        runner = await world.open()
        const repository = await world.createRepository()
        const run = await work(runner, [ask])
        const { id } = await nextRequest(run)
        const killed = crash('before', 'create', 'secrets', /-push-/)
        void runner.publish(run, id, allow(repository.input.url))
        await killed
        runner = await world.open()
        assert.equal((await runner.publish(run, id, allow(repository.input.url))).result, 'pushed')
        assert.equal((await repository.branches())[branch.name], commit('b'))
      })
    })

    test('a push or work whose limits come too late never starts, and can be tried again', async () => {
      runner = await world.open()
      const repository = await world.createRepository()
      const run = await work(runner, [ask])
      const { id } = await nextRequest(run)
      let shut = await world.letOut('push')
      await assert.rejects(runner.publish(run, id, allow(repository.input.url)), { code: 'not_ready' })
      assert.equal((await repository.branches())[branch.name], undefined)
      await shut()
      assert.equal((await runner.publish(run, id, allow(repository.input.url))).result, 'pushed')
      await runner.stop(run)

      const account = await connect(runner)
      const next = randomUUID()
      await runner.startStage(next, 'fetch', repository.input)
      shut = await world.letOut('agent')
      const start = () => runner.startStage(next, 'work', { account, prompt: say([]) })
      await assert.rejects(start(), { code: 'not_ready' })
      assert.deepEqual((await runner.status(next)).work, { state: 'not_started' })
      await shut()
      await start()
      assert.deepEqual(await ended(runner, next), { outcome: 'done' })
    })

    test('nothing starts if an image is missing, and nothing is left of the attempt', async () => {
      const image = 'sprout-k8s-test-missing.invalid/x:1'
      runner = await world.open({ gatewayImage: image })
      const { ready, problems } = await runner.check()
      assert.equal(ready, false)
      assert.match(problems.join(), /ImagePull/)
      await assert.rejects(runner.startSignIn(randomUUID(), 'subscription'), { code: 'not_ready' })
      assert.deepEqual(await world.left(), [])
    })
  })
})
