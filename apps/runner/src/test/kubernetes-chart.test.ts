/**
 * Installs charts/sprout as an operator does, with the real runner in its own pod, then turns agents
 * off and uninstalls it while a pod of an agent is still there. The rest of Sprout is left out.
 */
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { after, before, describe, test } from 'node:test'
import { clusterName, kubeconfig, program, skip, until } from './kubernetes/world.ts'

const root = fileURLToPath(new URL('../../../..', import.meta.url))

describe('charts/sprout in a cluster', { skip }, () => {
  const id = randomUUID().slice(0, 8)
  const release = `chart-${id}`
  const agents = `${release}-agents`
  const name = `${release}-sprout-runner`
  const images = { runner: `sprout-k8s-test-chart-runner:${id}`, gateway: `sprout-k8s-test-chart-gateway:${id}` }
  let context: string
  let apiAddress: string

  const kubectl = (args: string[], input?: string) => program('kubectl', ['--kubeconfig', kubeconfig!, '--context', context, ...args], input)
  const helm = (...args: string[]) => program('helm', ['--kubeconfig', kubeconfig!, '--kube-context', context, '-n', release, ...args])
  const image = (key: string, value: string) => ['--set', `${key}.repository=${value.split(':')[0]}`, '--set-string', `${key}.tag=${id}`]
  const install = (enabled: boolean) =>
    helm(
      ...['upgrade', '--install', release, join(root, 'charts/sprout'), '--create-namespace', '--wait', '--timeout', '180s'],
      ...['--set', 'api.replicaCount=0', '--set', 'web.replicaCount=0', '--set', 'postgresql.enabled=false', '--set', 'externalDatabase.url=postgres://unused'],
      // Nothing works here, so any image that the cluster has will do.
      ...['--set', `agents.enabled=${enabled}`, '--set', `agents.claudeImage=${images.gateway}`],
      ...image('agents.gitImage', images.gateway),
      ...image('agents.toolsImage', images.gateway),
      ...image('agents.runner.image', images.runner),
      ...image('agents.gateway.image', images.gateway),
    )
  /** What the runner says to the API, asked from beside it because only the API can reach it. */
  const check = async () => {
    const script = `const r=await fetch('http://127.0.0.1:3100/check',{method:'POST',body:'[]',headers:{Authorization:'Bearer '+process.env.SPROUT_RUNNER_SECRET}});console.log(await r.text())`
    return JSON.parse(await kubectl(['-n', agents, 'exec', `deploy/${name}`, '--', 'node', '--input-type=module', '-e', script])) as unknown
  }
  /** Whether the pod reaches the cluster's API. */
  const reaches = async (namespace: string, pod: string) => {
    const [host, port] = apiAddress.split(':')
    const script = `const s=require('net').connect({host:'${host}',port:${port},timeout:3000});for(const [e,t] of [['connect','reached'],['error','blocked'],['timeout','blocked']])s.on(e,()=>{console.log(t);process.exit()})`
    return kubectl(['-n', namespace, 'exec', pod, '--', 'node', '-e', script])
  }
  const start = async (namespace: string, pod: string, labels: object) => {
    const securityContext = { allowPrivilegeEscalation: false, capabilities: { drop: ['ALL'] }, runAsNonRoot: true, runAsUser: 2000, seccompProfile: { type: 'RuntimeDefault' } }
    const containers = [{ name: 'main', image: images.gateway, command: ['node', '-e', 'setInterval(()=>{},1000)'], securityContext }]
    const spec = { terminationGracePeriodSeconds: 0, automountServiceAccountToken: false, containers }
    await kubectl(['-n', namespace, 'create', '-f', '-'], JSON.stringify({ apiVersion: 'v1', kind: 'Pod', metadata: { name: pod, labels }, spec }))
    await kubectl(['-n', namespace, 'wait', `pod/${pod}`, '--for=condition=Ready', '--timeout=60s'])
  }
  const policies = async () => (await kubectl(['-n', agents, 'get', 'networkpolicies', '-o', 'name'])).split(/\s+/).filter(Boolean).map((one) => one.split('/')[1])
  /** For a while, because what a policy did can take a moment to end. */
  const staysShut = async () => {
    for (let i = 0; i < 5; i++) {
      assert.equal(await reaches(agents, 'left-over'), 'blocked')
      assert.equal(await reaches(release, 'outside'), 'reached')
      await new Promise((resolve) => setTimeout(resolve, 1000))
    }
  }

  before(async () => {
    const cluster = await clusterName()
    context = `kind-${cluster}`
    await program('docker', ['build', '-q', '--provenance=false', '-t', images.runner, '--target', 'runner-prod', root])
    await program('docker', ['build', '-q', '--provenance=false', '-t', images.gateway, '--target', 'gateway', join(root, 'apps/runner')])
    const temporary = await mkdtemp(join(tmpdir(), 'sprout-k8s-test-'))
    await program('docker', ['save', '-o', join(temporary, 'images.tar'), ...Object.values(images)])
    await program('kind', ['load', 'image-archive', join(temporary, 'images.tar'), '--name', cluster])
    await rm(temporary, { recursive: true })
    apiAddress = `${await kubectl(['-n', 'default', 'get', 'service', 'kubernetes', '-o', 'jsonpath={.spec.clusterIP}'])}:443`
  })
  after(async () => {
    await helm('uninstall', release, '--ignore-not-found').catch(() => {})
    await kubectl(['delete', 'namespace', agents, release, '--ignore-not-found'])
    await program('docker', ['rmi', '-f', ...Object.values(images)])
  })

  test('the installed runner starts, and finds nothing wrong with the cluster', async () => {
    await install(true)
    await start(release, 'outside', {})
    assert.deepEqual(await check(), { result: { ready: true, problems: [] } })
    const log = () => kubectl(['-n', agents, 'logs', `deploy/${name}`])
    await until('the log to say so', async () => (await log()).includes('Agents can start here.'))
    assert.doesNotMatch(await log(), /problem|error|did not/i)
  })

  test('every node has fetched the images of agents', async () => {
    const [nodes, ready] = await Promise.all([
      kubectl(['get', 'nodes', '-o', 'name']),
      kubectl(['-n', agents, 'get', `daemonset/${name}-images`, '-o', 'jsonpath={.status.numberReady}']),
    ])
    assert.equal(Number(ready), nodes.split(/\s+/).filter(Boolean).length)
  })

  test('what it makes has the name of the release', async () => {
    // Its test pods are gone again, so this looks while there is one.
    const checking = check()
    let found = ''
    while (!found) found = await kubectl(['-n', agents, 'get', 'pods', '-l', `sprout.agents=${name}`, '-o', 'name'])
    assert.ok(found.split(/\s+/).every((pod) => pod.startsWith(`pod/${name}-`)), found)
    await checking
  })

  test('a pod that is left when agents are turned off stays shut in', async () => {
    await start(agents, 'left-over', { 'sprout.kind': 'tools', 'sprout.agents': name })
    // This one did not wait for its limits, as those of the runner do.
    await until('it to be shut in', async () => (await reaches(agents, 'left-over')) === 'blocked')
    await staysShut()
    await install(false)
    assert.deepEqual(await policies(), [`${name}-default`])
    assert.equal(await kubectl(['-n', agents, 'get', 'deployments', '-o', 'name']), '')
    await staysShut()
  })

  test('and agents can be turned on again', async () => {
    await install(true)
    assert.ok((await policies()).length > 1)
    assert.deepEqual(await check(), { result: { ready: true, problems: [] } })
  })

  test('nor does uninstalling let it out', async () => {
    await helm('uninstall', release, '--wait')
    assert.deepEqual(await policies(), [`${name}-default`])
    await staysShut()
  })
})
