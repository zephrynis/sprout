/**
 * Which pods the runner asks Kubernetes for, and what it makes of those it finds. Needs no cluster,
 * so unlike the other tests of this backend it also runs in CI.
 */
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { afterEach, beforeEach, describe, test } from 'node:test'
import { type Kind, defaultDockerLimits } from '../docker/docker.ts'
import type { GatewayConfig } from '../gateway/gateway.ts'
import { type KubernetesConfig, KubernetesRunner } from '../kubernetes/kubernetes.ts'
import { claudeAgent, codexAgent, programs } from '../programs.ts'
import { type AllowedPush, defaultLimits } from '../runner.ts'
import { Memory, type StoredPod } from './kubernetes/memory.ts'

const name = 'sprout-agents'
const commit = (digit: string) => digit.repeat(40)
const branch = { name: 'sprout/spr-1-abcd/1-first', commit: commit('b') }
const allowed: AllowedPush = {
  repository: 'acme/app',
  url: 'https://code.test/acme/app.git',
  prefix: 'sprout/spr-1-abcd',
  branches: [{ ...branch, expected: null, mayRewrite: true }],
  startingBranch: 'main',
  startingCommit: commit('a'),
  committerEmail: 'ada@example.com',
  allowWorkflowChanges: false,
  token: 'push-token-value',
}
const fetchInput = {
  repository: 'acme/app',
  url: allowed.url,
  branches: [{ name: 'main', commit: commit('a') }],
  token: 'fetch-token-value',
}
const config: KubernetesConfig = {
  ...defaultDockerLimits,
  name,
  cluster: { url: 'https://unused.invalid', ca: '', token: async () => '', namespace: 'agents' },
  clusterAddresses: ['10.96.0.1:443'],
  control: {},
  // There is no network here to test.
  allowUnrestrictedNetwork: true,
  allowSharedProcessLimit: true,
  storage: { work: '3Gi', clean: '2Gi', account: '1Gi' },
  pods: {},
  gatewayImage: 'gateway',
  agents: {
    claude: { ...claudeAgent('claude'), reader: () => () => [], hosts: ['agent.test:443'] },
    codex: { ...codexAgent('codex'), reader: () => () => [], hosts: ['other-agent.test:443'] },
  },
  programs: programs({ git: 'git', tools: 'tools' }),
  hosts: { tools: [] },
  privateHosts: [],
  openInternet: true,
  blockedAddresses: ['8.8.4.4'],
  limits: { ...defaultLimits, turns: 7 },
}

async function until<T>(what: string, read: () => T | Promise<T>): Promise<NonNullable<T>> {
  for (const deadline = Date.now() + 10_000; Date.now() < deadline; ) {
    const value = await read()
    if (value) return value
    await new Promise((resolve) => setTimeout(resolve, 5))
  }
  throw new Error(`Timed out waiting for ${what}.`)
}

describe('the pods of the Kubernetes runner', () => {
  let cluster: Memory
  let runner: KubernetesRunner
  let account: string
  let run: string

  const nameOf = (pod: StoredPod) => pod.metadata.name
  const madeOf = (kind: Kind) => cluster.made.filter(({ metadata }) => metadata.labels?.['sprout.kind'] === kind)
  const only = (pods: StoredPod[]) => {
    assert.equal(pods.length, 1)
    return pods[0]
  }
  const mounts = ({ spec }: StoredPod) =>
    spec.volumes
      .flatMap(({ name, persistentVolumeClaim: claim }) => {
        if (!claim) return []
        const mount = spec.containers[0].volumeMounts.find((one) => one.name === name)!
        // Both have to say so: the claim keeps the node from changing the owner of the files.
        assert.equal(claim.readOnly, mount.readOnly)
        return `${claim.claimName}:${mount.mountPath}:${mount.readOnly ? 'ro' : 'rw'}`
      })
      .sort()
  const work = () => runner.startStage(run, 'work', { account, prompt: 'Do it' })
  /** Has the agent ask to publish, and gives the request's ID. */
  const ask = async () => {
    const id = randomUUID()
    const gateway = cluster.pods('gateway').find(({ metadata }) => metadata.labels?.['sprout.request'] === 'taken')!
    const request = { kind: 'publish', repository: 'acme/app', branches: [{ ...branch, title: 'x', description: '' }] }
    cluster.print(nameOf(gateway), { request: { id, ask: request } })
    await until('the request', async () => (await runner.requests(run)).length > 0)
    return id
  }
  const restart = async () => {
    await runner.close()
    runner = await KubernetesRunner.open(config)
  }

  beforeEach(async () => {
    const pushed = { result: 'pushed', branches: [{ name: branch.name, before: null, after: branch.commit, rewritten: false }] }
    cluster = new Memory({
      gateway: () => ({ prints: [{ ready: true }] }),
      probe: () => ({ prints: [[]], ends: 0 }),
      account: () => ({ prints: [{ signedIn: true }], ends: 0 }),
      clear: () => ({ ends: 0 }),
      fetch: () => ({ prints: [{ ok: true }], ends: 0 }),
      changes: () => ({ prints: [[]], ends: 0 }),
      check: () => ({ prints: [{ result: 'checked', commits: [branch.commit] }], ends: 0 }),
      push: () => ({ prints: [pushed], ends: 0 }),
    })
    cluster.use()
    account = randomUUID()
    run = randomUUID()
    cluster.create('persistentvolumeclaims', `${name}-account-${account}`, { 'sprout.agents': name, 'sprout.kind': 'account', 'sprout.account': account }, {})
    runner = await KubernetesRunner.open(config)
  })
  afterEach(() => runner.close())

  test('hold only the volumes they need, and can only write to their own', async () => {
    await runner.startStage(run, 'fetch', fetchInput)
    await until('the fetch', async () => (await runner.status(run)).fetch.state === 'ended')
    await work()
    const id = await ask()
    assert.equal((await runner.publish(run, id, allowed)).result, 'pushed')
    cluster.end(nameOf(only(cluster.pods('agent'))), 0)
    for await (const _event of runner.events(run, 0)) continue

    const claim = (kind: string) => `${name}-${kind}-${run}`
    const expected: Partial<Record<Kind, string[]>> = {
      fetch: [`${claim('clean')}:/clean:rw`],
      agent: [`${name}-account-${account}:/claude:rw`, `${claim('work')}:/work:rw`],
      tools: [`${claim('clean')}:/clean:ro`, `${claim('work')}:/work:rw`],
      check: [`${claim('checked')}:/checked:rw`, `${claim('clean')}:/clean:ro`, `${claim('drop')}:/drop:ro`],
      push: [`${claim('checked')}:/checked:ro`, `${claim('clean')}:/clean:ro`],
      changes: [`${claim('clean')}:/clean:ro`, `${claim('work')}:/work:ro`],
    }
    for (const [kind, all] of Object.entries(expected)) assert.deepEqual(mounts(only(madeOf(kind as Kind))), all, kind)
    // Only the gateway that takes commits has them. Those for fetching, pushing and tests have nothing.
    const isTaking = ({ metadata }: StoredPod) => metadata.labels?.['sprout.request'] === 'taken'
    assert.deepEqual(mounts(only(madeOf('gateway').filter(isTaking))), [`${claim('drop')}:/drop:rw`])
    const others = madeOf('gateway').filter((pod) => !isTaking(pod))
    assert.ok(others.length >= 3)
    for (const pod of others) assert.deepEqual(mounts(pod), [])
    for (const { spec } of cluster.made) assert.equal(spec.automountServiceAccountToken, false)
  })

  test('that check and push read through groups, and have a user of their own', async () => {
    await work()
    await runner.publish(run, await ask(), allowed)
    const { fsGroup, supplementalGroups, runAsUser, runAsGroup } = only(madeOf('check')).spec.securityContext
    // What it writes to is its own. The groups are those of the fetch and the gateway.
    assert.deepEqual({ fsGroup, supplementalGroups, runAsUser, runAsGroup }, { fsGroup: 7000, supplementalGroups: [3000, 5000], runAsUser: 7000, runAsGroup: 7000 })
    const push = only(madeOf('push')).spec.securityContext
    assert.deepEqual([push.runAsUser, push.fsGroup, push.supplementalGroups], [6000, undefined, [3000, 7000]])
    const gateway = madeOf('gateway').find(({ metadata }) => metadata.labels?.['sprout.request'] === 'taken')!
    assert.equal(gateway.spec.securityContext.fsGroup, 5000)
  })

  test('that check get neither the token nor the address, and no way out', async () => {
    await work()
    await runner.publish(run, await ask(), allowed)
    const check = only(madeOf('check'))
    assert.doesNotMatch(JSON.stringify([check, cluster.inputs.get(nameOf(check))]), /push-token-value|code\.test|_PROXY/)
    assert.equal(check.metadata.labels?.['sprout.cell'], undefined)
    assert.deepEqual(cluster.names('secrets'), [])
  })

  test('have the internet only where repository code runs', async () => {
    await runner.startStage(run, 'fetch', fetchInput)
    await until('the fetch', async () => (await runner.status(run)).fetch.state === 'ended')
    await work()
    await runner.publish(run, await ask(), allowed)
    const gateways = madeOf('gateway').map(({ spec }) => spec.containers[0].env)
    const configs = gateways.map((env) => JSON.parse(env.find(({ name }) => name === 'GATEWAY')!.value) as GatewayConfig)
    const access = (name: string) => configs.flatMap(({ grants }) => grants).filter((grant) => grant.name === name).map(({ hosts, internet, plain }) => ({ hosts, internet, plain }))
    for (const one of access('tools')) assert.deepEqual(one, { hosts: [], internet: true, plain: true })
    for (const one of access('agent')) assert.deepEqual(one, { hosts: ['agent.test:443'], internet: false, plain: false })
    for (const kind of ['fetch', 'push']) assert.deepEqual(access(kind), [{ hosts: ['code.test:443'], internet: false, plain: false }], kind)
    assert.ok(access('tools').length > 0 && access('agent').length > 0)
    // Those that look public and are not: the operator's, the cluster's own, and the node.
    for (const { blockedAddresses } of configs) assert.deepEqual(blockedAddresses, ['8.8.4.4', '10.96.0.1'])
    for (const env of gateways) assert.match(JSON.stringify(env), /"HOST_ADDRESS","valueFrom":\{"fieldRef":\{"fieldPath":"status.hostIP"/)
    // Node's own fetch, which corepack uses, goes by none of the others.
    const names = (kind: Kind) => only(madeOf(kind)).spec.containers[0].env.map(({ name }) => name).filter((name) => /proxy/i.test(name)).sort()
    assert.deepEqual(names('tools'), ['HTTPS_PROXY', 'HTTP_PROXY', 'NODE_USE_ENV_PROXY', 'NO_PROXY', 'http_proxy', 'https_proxy', 'no_proxy'])
    for (const kind of ['agent', 'fetch', 'push'] as const) assert.deepEqual(names(kind), ['HTTPS_PROXY', 'NO_PROXY', 'https_proxy'], kind)
  })

  test('that work are told how many turns there are', async () => {
    await work()
    assert.deepEqual(cluster.inputs.get(nameOf(only(cluster.pods('agent')))), { prompt: 'Do it', turns: 7 })
  })

  test('that work get the whole prompt, also with characters that end a line for some', async () => {
    const prompt = 'one\u2028two\u2029three'
    await runner.startStage(run, 'work', { account, prompt })
    assert.deepEqual(cluster.inputs.get(nameOf(only(cluster.pods('agent')))), { prompt, turns: 7 })
  })

  test('that only read are told so', async () => {
    await runner.startStage(run, 'work', { account, prompt: 'Look at it', readOnly: true })
    assert.deepEqual(cluster.inputs.get(nameOf(only(cluster.pods('agent')))), { prompt: 'Look at it', turns: 7, readOnly: true })
  })

  test('of Codex have its account and nothing else, not even the files, and never what Claude Code may reach', async () => {
    const codexAccount = randomUUID()
    await runner.startSignIn(codexAccount, 'subscription', 'codex')
    const signingIn = only(cluster.pods('signIn'))
    assert.deepEqual(mounts(signingIn), [`${name}-account-${codexAccount}:/codex:rw`])
    cluster.end(nameOf(signingIn), 0)
    await until('the account to be free', () => runner.account(codexAccount).catch(() => null))

    const model = 'gpt-6.2-sol'
    await runner.startStage(run, 'work', { account: codexAccount, prompt: 'Look at it', model, readOnly: true })
    const agent = only(cluster.pods('agent'))
    assert.deepEqual(mounts(agent), [`${name}-account-${codexAccount}:/codex:rw`])
    assert.deepEqual(cluster.inputs.get(nameOf(agent)), { prompt: 'Look at it', turns: 7, model, readOnly: true })
    const env = (pod: StoredPod) => pod.spec.containers[0].env
    // So the command server offers it reading, and nothing that runs a command.
    const tools = env(only(cluster.pods('tools')))
    assert.deepEqual(tools.filter(({ name }) => name === 'READ_ONLY' || name === 'NO_FILE_TOOLS').map(({ value }) => value), ['1', '1'])
    for (const kind of ['signIn', 'agent']) {
      const grants = madeOf('gateway').flatMap((pod) => (JSON.parse(env(pod).find(({ name }) => name === 'GATEWAY')!.value) as GatewayConfig).grants)
      const own = grants.filter((grant) => grant.name === kind && grant.hosts.includes('other-agent.test:443'))
      assert.deepEqual(own.map(({ hosts }) => hosts), [['other-agent.test:443']], kind)
    }
  })

  test('are of the program that the account is for', async () => {
    assert.deepEqual((await runner.agents()).map((one) => one.name), ['claude', 'codex'])
    await assert.rejects(runner.startSignIn(account, 'subscription', 'codex'), { code: 'conflict' })
    await assert.rejects(runner.startSignIn(randomUUID(), 'console', 'codex'), { code: 'invalid' })
    await assert.rejects(runner.startSignIn(randomUUID(), 'api_key'), { code: 'invalid' })
    // Taken away by the operator, with an account that is still there.
    const codexAccount = randomUUID()
    await runner.startSignIn(codexAccount, 'subscription', 'codex')
    cluster.end(nameOf(only(cluster.pods('signIn'))), 0)
    await runner.close()
    runner = await KubernetesRunner.open({ ...config, agents: { claude: config.agents.claude } })
    await assert.rejects(runner.startSignIn(randomUUID(), 'subscription', 'codex'), { code: 'not_ready' })
    await until('the account to be free', () => runner.account(codexAccount).then(() => false, (error: { code?: string }) => error.code === 'not_ready'))
    assert.match((await runner.removeAccount(codexAccount)).output, /Codex could not sign out/)
    assert.equal(cluster.names('persistentvolumeclaims').some((one) => one.includes(codexAccount)), false)
  })

  describe('starting work', () => {
    test('sets up the rest while the account is prepared, but the agent waits for that', async () => {
      cluster.startsAfter = (kind) => (kind === 'account' || kind === 'clear' ? 150 : 10)
      const isOver = (kind: Kind) => madeOf(kind).length > 0 && madeOf(kind).every(({ status }) => status.phase === 'Succeeded')
      const starting = work()
      await until('the tools', () => cluster.pods('tools')[0]?.status.phase === 'Running')
      assert.deepEqual([isOver('account'), madeOf('clear').length, madeOf('agent').length], [false, 0, 0])
      await until('the agent', () => madeOf('agent').length > 0)
      assert.deepEqual([isOver('account'), isOver('clear')], [true, true])
      await starting
    })

    test('leaves nothing behind if nobody is signed in or the account cannot be cleared', async () => {
      cluster.startsAfter = (kind) => (kind === 'account' ? 100 : 10)
      cluster.behaviours.account = () => ({ prints: [{ signedIn: false }], ends: 0 })
      await assert.rejects(work(), { code: 'not_found' })
      cluster.behaviours.account = () => ({ prints: [{ signedIn: true }], ends: 0 })
      cluster.behaviours.clear = () => ({ ends: 1 })
      await assert.rejects(work(), /clear container/)
      assert.deepEqual([madeOf('agent'), cluster.names('pods'), cluster.names('networkpolicies'), cluster.names('configmaps')], [[], [], [], []])
      assert.deepEqual(cluster.names('persistentvolumeclaims'), [`${name}-account-${account}`])
      cluster.behaviours.clear = () => ({ ends: 0 })
      await work()
    })

    test('keeps the account locked until its pods are gone, also if the rest fails first', async () => {
      cluster.startsAfter = (kind) => (kind === 'account' ? 200 : 10)
      cluster.behaviours.gateway = () => ({ ends: 1 })
      await assert.rejects(work())
      assert.deepEqual(cluster.names('pods'), [])
    })
  })

  describe('the test of the network', () => {
    /** One test takes two. */
    const probes = () => madeOf('probe').length

    test('is made once for all who wait for it, and ahead for someone who is about to start', async () => {
      await runner.prepare()
      await runner.prepare()
      assert.deepEqual(await Promise.all([runner.check(), runner.check()]), [{ ready: true, problems: [] }, { ready: true, problems: [] }])
      await work()
      await runner.prepare()
      assert.equal(probes(), 2)
    })

    test('holds up the start until it has ended well, and is not repeated at once if it fails', async () => {
      cluster.behaviours.probe = () => ({ prints: [['reached the internet']], ends: 0 })
      await runner.prepare()
      await assert.rejects(work(), { code: 'not_ready' })
      assert.equal(probes(), 2)
      await runner.prepare()
      assert.equal(probes(), 2)
      assert.deepEqual([madeOf('agent'), madeOf('tools')], [[], []])
      // Starting itself always makes sure.
      await assert.rejects(work(), { code: 'not_ready' })
      assert.equal(probes(), 4)
      assert.deepEqual(cluster.names('pods'), [])
    })
  })

  describe('a check that outlives its runner', () => {
    test('is waited for and used, and not done again', async () => {
      cluster.behaviours.check = () => ({})
      await work()
      const id = await ask()
      const lost = assert.rejects(runner.publish(run, id, allowed))
      const check = nameOf(await until('the check', () => cluster.pods('check').find(({ status }) => status.phase === 'Running')))
      await until('the Secret to be gone', () => cluster.names('secrets').length === 0)
      await restart()
      await lost
      const publishing = runner.publish(run, id, allowed)
      cluster.print(check, { result: 'checked', commits: [branch.commit] })
      cluster.end(check, 0)
      assert.equal((await publishing).result, 'pushed')
      assert.equal(madeOf('check').length, 1)
      assert.equal(madeOf('push').length, 1)
      // Nor is it pushed again once its pods are gone.
      for (const kind of ['check', 'push'] as const) for (const pod of cluster.pods(kind)) cluster.lose(nameOf(pod))
      await restart()
      assert.equal((await runner.publish(run, id, allowed)).result, 'pushed')
      assert.equal(madeOf('push').length, 1)
    })

    test('is done again if it never got its input', async () => {
      await work()
      const id = await ask()
      await runner.close()
      const left = `${name}-check-${randomUUID()}`
      const labels = { 'sprout.agents': name, 'sprout.kind': 'check', 'sprout.run': run, 'sprout.request': id, 'sprout.rules': 'x' }
      cluster.create('pods', left, labels, { spec: { volumes: [{ name: 'input', secret: { secretName: left } }], containers: [] } })
      runner = await KubernetesRunner.open(config)
      assert.deepEqual(cluster.pods('check'), [])
      assert.equal((await runner.publish(run, id, allowed)).result, 'pushed')
    })

    test('ends with the run, and nothing is pushed', async () => {
      cluster.behaviours.check = () => ({})
      await work()
      const id = await ask()
      const publishing = runner.publish(run, id, allowed)
      await until('the check', () => cluster.pods('check').find(({ status }) => status.phase === 'Running'))
      await runner.stop(run)
      assert.equal((await publishing).result, 'refused')
      assert.deepEqual(madeOf('push'), [])
    })
  })

  describe('after the work', () => {
    test('repository code is gone before the account is cleared, also if that fails', async () => {
      await work()
      let left: number | undefined
      cluster.behaviours.clear = () => {
        left ??= cluster.pods('tools').length + cluster.names('networkpolicies').length
        return { ends: 1 }
      }
      cluster.end(nameOf(only(cluster.pods('agent'))), 0)
      await until('the account to be cleared', () => left !== undefined)
      assert.equal(left, 0)
      cluster.behaviours.clear = () => ({ ends: 0 })
    })

    test('the account is cleared also if the pod of the agent is lost', async () => {
      await work()
      const before = madeOf('clear').length
      cluster.lose(nameOf(only(cluster.pods('agent'))))
      await until('the account to be cleared', () => madeOf('clear').length > before)
    })

    test('an account is left alone while another agent waits to start with it', async () => {
      await work()
      const before = madeOf('clear').length
      const next = `${name}-agent-${randomUUID()}`
      const labels = { 'sprout.agents': name, 'sprout.kind': 'agent', 'sprout.run': randomUUID(), 'sprout.account': account }
      cluster.create('pods', next, labels, { spec: { volumes: [{ name: 'input', secret: { secretName: next } }], containers: [] } })
      cluster.end(nameOf(cluster.pods('agent').find((pod) => nameOf(pod) !== next)!), 0)
      await until('the work to be over', () => cluster.pods('tools').length === 0)
      // Waits for whoever is watching the work.
      await runner.close()
      assert.equal(madeOf('clear').length, before)
      await assert.rejects(runner.removeAccount(account), { code: 'conflict' })
    })
  })

  test('and all volumes are gone once the run is removed, but not the account', async () => {
    await work()
    await runner.publish(run, await ask(), allowed)
    assert.equal(cluster.names('persistentvolumeclaims').length, 5)
    await runner.remove(run)
    assert.deepEqual(cluster.names('persistentvolumeclaims'), [`${name}-account-${account}`])
    assert.deepEqual(cluster.names('pods'), [])
    assert.deepEqual(cluster.names('configmaps'), [`${name}-note-stop-${run}`])
  })
})
