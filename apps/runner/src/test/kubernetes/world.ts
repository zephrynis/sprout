/**
 * A real cluster for the tests, with stand-in programs and a stand-in code host. It is set up with
 * the policies and the Role of charts/sprout, and the runner gets no more access than that Role.
 *
 * It has to be a throwaway one made with `kind`, named by its own kubeconfig file. No other file is
 * ever read, so the tests cannot end up in a cluster that someone uses.
 */
import { execFile } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { type Program, defaultDockerLimits } from '../../docker/docker.ts'
import type { AgentStep } from '../../fake.ts'
import { type KubernetesConfig, KubernetesRunner } from '../../kubernetes/kubernetes.ts'
import { type FetchInput, type RunId, type Runner, defaultLimits } from '../../runner.ts'

const execute = promisify(execFile)
const folder = (path: string) => fileURLToPath(new URL(path, import.meta.url))

export const kubeconfig = process.env.SPROUT_TEST_KUBECONFIG
export const skip = kubeconfig ? (false as const) : 'SPROUT_TEST_KUBECONFIG does not name a kind cluster'

export const program = async (name: string, args: string[], input?: string) => {
  const running = execute(name, args, { maxBuffer: 50_000_000 })
  running.child.stdin?.end(input)
  return (await running).stdout.trim()
}
const docker = (...args: string[]) => program('docker', args)

/** The cluster's name, once it is certain that this is one of kind's on this machine. */
export async function clusterName() {
  const config = ['--kubeconfig', kubeconfig!, 'config']
  const context = await program('kubectl', [...config, 'current-context'])
  const server = await program('kubectl', [...config, 'view', '--minify', '-o', 'jsonpath={.clusters[0].cluster.server}'])
  const name = /^kind-(.+)$/.exec(context)?.[1]
  if (!name || new URL(server).hostname !== '127.0.0.1') throw new Error(`${context} at ${server} is not a kind cluster on this machine.`)
  if (!(await program('kind', ['get', 'clusters'])).split(/\s+/).includes(name)) throw new Error(`kind does not know ${name}.`)
  return name
}

export const signInCode = 'dummy-code'
export const commit = (digit: string) => digit.repeat(40)
export const say = (steps: AgentStep[]) => JSON.stringify(steps)

export type World = Awaited<ReturnType<typeof createWorld>>

export async function createWorld() {
  const cluster = await clusterName()
  /** The `kubectl` program with full access, so that the tests see things from outside the code they test. */
  const kubectl = (args: string[], input?: string) =>
    program('kubectl', ['--kubeconfig', kubeconfig!, '--context', `kind-${cluster}`, ...args], input)

  const id = randomUUID().slice(0, 8)
  const release = `sprout-test-${id}`
  const namespace = `${release}-agents`
  const images = { real: `sprout-k8s-test-gateway:${id}`, gateway: `sprout-k8s-test-gateway-with-names:${id}`, standIn: `sprout-k8s-test-stand-in:${id}` }
  const standIn = (name: string): Program => ({ image: images.standIn, command: ['node', '/app/stand-in.mts', name] })

  const build = (tag: string, target: string, ...rest: string[]) => docker('build', '-q', '--provenance=false', '-t', tag, '--target', target, ...rest)
  const buildTest = (tag: string, target: string) =>
    build(tag, target, '--build-arg', `GATEWAY=${images.real}`, '--build-arg', `CODE_HOST=code-host.${release}.svc.cluster.local`, '-f', folder('Dockerfile'), folder('..'))
  await build(images.real, 'gateway', folder('../../..'))
  await buildTest(images.gateway, 'gateway')
  await buildTest(images.standIn, 'stand-in')
  const temporary = await mkdtemp(join(tmpdir(), 'sprout-k8s-test-'))
  const archive = join(temporary, 'images.tar')
  await docker('save', '-o', archive, images.gateway, images.standIn)
  await program('kind', ['load', 'image-archive', archive, '--name', cluster])
  await rm(temporary, { recursive: true })

  // The code host is outside: in a namespace without any policies.
  await kubectl(['create', 'namespace', release])
  const outside = (name: string, args: string[], more: object = {}) =>
    kubectl(
      ['apply', '-f', '-'],
      JSON.stringify({
        apiVersion: 'v1',
        kind: 'Pod',
        metadata: { name, namespace: release, labels: { app: name } },
        spec: { terminationGracePeriodSeconds: 0, containers: [{ name: 'main', image: images.standIn, command: ['node', '/app/stand-in.mts', ...args] }], ...more },
      }),
    )
  await outside('code-host', ['codeHost', '0.0.0.0'])
  const service = {
    apiVersion: 'v1',
    kind: 'Service',
    metadata: { name: 'code-host', namespace: release },
    spec: { selector: { app: 'code-host' }, ports: [443, 8080].map((port) => ({ name: `port-${port}`, port })) },
  }
  await kubectl(['apply', '-f', '-'], JSON.stringify(service))
  await kubectl(['-n', release, 'wait', 'pod/code-host', '--for=condition=Ready', '--timeout=120s'])
  const codeHostAddress = await kubectl(['-n', release, 'get', 'pod', 'code-host', '-o', 'jsonpath={.status.podIP}'])

  // Gateways may only go to public addresses, so the way to the code host is an exception.
  const egress = [{ to: [{ namespaceSelector: { matchLabels: { 'kubernetes.io/metadata.name': release } }, podSelector: { matchLabels: { app: 'code-host' } } }] }]
  const manifests = await program('helm', [
    ...['template', 'sprout', folder('../../../../../charts/sprout'), '--namespace', release],
    ...['--set', 'agents.enabled=true', '--set', 'agents.claudeImage=unused'],
    ...['--set', `agents.gateway.image.repository=${images.gateway.split(':')[0]}`, '--set-string', `agents.gateway.image.tag=${id}`, '--set-json', `agents.network.extraGatewayEgress=${JSON.stringify(egress)}`],
    ...['namespace', 'rbac', 'network', 'control'].flatMap((name) => ['--show-only', `templates/agents/${name}.yaml`]),
  ])
  await kubectl(['apply', '-f', '-'], manifests)
  await kubectl(['-n', namespace, 'rollout', 'status', 'deployment/sprout-runner-control', '--timeout=120s'])
  const token = await kubectl(['-n', namespace, 'create', 'token', 'sprout-runner', '--duration=6h'])
  const own = JSON.parse(await kubectl(['config', 'view', '--minify', '--raw', '-o', 'json'])) as {
    clusters: { cluster: { server: string; 'certificate-authority-data': string } }[]
  }
  const { server, 'certificate-authority-data': ca } = own.clusters[0].cluster
  const addressOf = (name: string, from: string) => kubectl(['-n', from, 'get', 'service', name, '-o', 'jsonpath={.spec.clusterIP}'])
  const clusterApi = `${await addressOf('kubernetes', 'default')}:443`
  const nameServer = await addressOf('kube-dns', 'kube-system')

  /** Reads the branches of a repository on the code host, after changing them if some are given. */
  const control = async (path: string, branches: Record<string, string> = {}) => {
    const command = ['node', '/app/stand-in.mts', 'control', `http://127.0.0.1:8080${path}`, JSON.stringify(branches)]
    return JSON.parse(await kubectl(['-n', release, 'exec', 'code-host', '--', ...command])) as Record<string, string>
  }

  const megabyte = 1024 * 1024
  const config: KubernetesConfig = {
    name: 'sprout-agents',
    cluster: { url: server, ca: Buffer.from(ca, 'base64').toString(), token: async () => token, namespace },
    clusterAddresses: [clusterApi, `${nameServer}:53`],
    control: { 'app.kubernetes.io/instance': 'sprout', 'app.kubernetes.io/component': 'network-control' },
    allowUnrestrictedNetwork: false,
    allowSharedProcessLimit: false,
    storage: { work: '100Mi', clean: '100Mi', account: '10Mi' },
    pods: {},
    gatewayImage: images.gateway,
    programs: {
      signIn: { subscription: standIn('signIn'), console: standIn('signIn') },
      account: standIn('account'),
      signOut: standIn('signOut'),
      clear: standIn('clear'),
      changes: standIn('changes'),
      check: standIn('check'),
      fetch: standIn('fetch'),
      push: standIn('push'),
      agent: standIn('agent'),
      tools: standIn('tools'),
    },
    agentReader: () => (line) => {
      try {
        return [JSON.parse(line)]
      } catch {
        return []
      }
    },
    hosts: { agent: ['agent.test:443'], tools: ['tools.test:443', 'private.test:443', 'localhost:8080'] },
    privateHosts: ['agent.test:443', 'tools.test:443', 'code.test:443'],
    openInternet: true,
    blockedAddresses: [],
    limits: defaultLimits,
    ...defaultDockerLimits,
    resources: { agent: { memory: 256 * megabyte, cpus: 0.5 }, tools: { memory: 256 * megabyte, cpus: 1 } },
  }

  const inside = (args: string[], input?: string) => kubectl(['-n', namespace, ...args], input)
  const kinds = 'pods,persistentvolumeclaims,configmaps,secrets,networkpolicies'

  return {
    config,
    codeHostAddress,
    clusterApi,
    nameServer,
    namespace,
    outsideNamespace: release,
    standIn,
    outside,
    kubectl,
    /** `kubectl` in the namespace of the agents. */
    inside,
    /**
     * Lets pods of this kind out, as if the cluster had not applied its limits to them yet. For
     * Kubernetes that is the same: policies only add up. Returns what ends it.
     */
    async letOut(kind: string) {
      const spec = { podSelector: { matchLabels: { 'sprout.kind': kind } }, policyTypes: ['Egress'], egress: [{}] }
      const metadata = { name: `late-${kind}` }
      await inside(['create', '-f', '-'], JSON.stringify({ apiVersion: 'networking.k8s.io/v1', kind: 'NetworkPolicy', metadata, spec }))
      return () => inside(['delete', 'networkpolicy', metadata.name, '--ignore-not-found'])
    },
    /** All that runners made there and is still there, as `kind/name`. */
    async left(labels: Record<string, string> = {}) {
      const selector = Object.entries({ 'sprout.agents': config.name, ...labels }).map(([name, value]) => `${name}=${value}`)
      const all = await inside(['get', kinds, '-l', selector.join(','), '-o', 'name'])
      return all.split(/\s+/).filter(Boolean)
    },
    async pods(run: RunId, kind: string) {
      const found = await inside(['get', 'pods', '-l', `sprout.run=${run},sprout.kind=${kind}`, '-o', 'name'])
      return found.split(/\s+/).filter(Boolean).map((name) => name.replace('pod/', ''))
    },
    async createRepository() {
      const path = `/acme/${randomUUID()}.git`
      await control(path, { main: commit('a') })
      const input: FetchInput = {
        repository: 'acme/app',
        url: `https://code.test${path}`,
        branches: [{ name: 'main', commit: commit('a') }],
        token: 'fetch-token-value',
      }
      return { input, set: async (branches: Record<string, string>) => void (await control(path, branches)), branches: () => control(path) }
    },
    open: (changes: Partial<KubernetesConfig> = {}) => KubernetesRunner.open({ ...config, ...changes }),
    /** Takes away all that runners made, whatever state they left it in. */
    clear: () => inside(['delete', kinds, '-l', `sprout.agents=${config.name}`, '--grace-period=1']),
    async close() {
      await kubectl(['delete', 'namespace', namespace, release])
      await docker('rmi', '-f', ...Object.values(images))
    },
  }
}

export async function until<T>(what: string, read: () => Promise<T | null | undefined | false>): Promise<T> {
  const deadline = Date.now() + 90_000
  while (Date.now() < deadline) {
    const value = await read()
    if (value) return value
    await new Promise((resolve) => setTimeout(resolve, 200))
  }
  throw new Error(`Timed out waiting for ${what}.`)
}

export async function connect(runner: Runner) {
  const account = randomUUID()
  const id = await runner.startSignIn(account, 'subscription')
  await runner.enterCode(id, signInCode)
  await until('the sign-in', async () => (await runner.signIn(id)).state === 'done')
  return account
}

export async function work(runner: Runner, steps: AgentStep[], account?: string) {
  const run = randomUUID()
  await runner.startStage(run, 'work', { account: account ?? (await connect(runner)), prompt: say(steps) })
  return run
}

export const ended = (runner: Runner, run: RunId) =>
  until('the work to end', async () => {
    const { work } = await runner.status(run)
    return work.state === 'ended' && work.end
  })
