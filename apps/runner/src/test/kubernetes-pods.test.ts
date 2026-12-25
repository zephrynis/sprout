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
import { programs } from '../programs.ts'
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
  programs: programs({ claude: 'claude', git: 'git', tools: 'tools' }),
  agentReader: () => () => [],
  hosts: { agent: ['agent.test:443'], tools: [] },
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
