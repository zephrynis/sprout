/** Real Docker for the tests, with stand-in programs and a stand-in code host. */
import { execFile } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { type DockerConfig, DockerRunner, type Program, defaultDockerLimits } from '../../docker/docker.ts'
import { Engine } from '../../docker/engine.ts'
import type { AgentStep } from '../../fake.ts'
import { type FetchInput, type RunId, defaultLimits } from '../../runner.ts'

const run = promisify(execFile)

/** The `docker` program, so that the tests see things from outside the code they test. */
export const docker = async (...args: string[]) => (await run('docker', args, { maxBuffer: 50_000_000 })).stdout.trim()

/** Without Docker the tests are skipped, but never in CI, where nobody would notice. */
export const skip = await docker('version', '--format', '{{.Server.Version}}').then(
  () => false as const,
  (error: Error) => {
    if (process.env.CI) throw error
    return 'Docker is not running'
  },
)

export const gatewayImage = 'sprout-agents-gateway:test'
export const standInImage = 'sprout-agents-stand-in:test'
export const signInCode = 'dummy-code'
export const commit = (digit: string) => digit.repeat(40)
export const say = (steps: AgentStep[]) => JSON.stringify(steps)

const folder = (path: string) => fileURLToPath(new URL(path, import.meta.url))
const standIn = (name: string): Program => ({ image: standInImage, command: ['node', '/app/stand-in.mts', name] })

export type World = Awaited<ReturnType<typeof createWorld>>

export async function createWorld() {
  const name = `sprout-test-${randomUUID().slice(0, 8)}`
  await docker('build', '-q', '-t', gatewayImage, '--target', 'gateway', folder('../../..'))
  await docker('build', '-q', '-t', standInImage, folder('.'))
  const address = process.env.DOCKER_HOST ?? (await docker('context', 'inspect', '--format', '{{.Endpoints.docker.Host}}'))
  const socketPath = address.replace(/^(unix|npipe):\/\//, '')
  const engine = new Engine(socketPath)

  // The runner finds this network and leaves it as it is. Its own would keep the code host apart from the gateway.
  const outer = `${name}-outer`
  await docker('network', 'create', outer)
  const codeHost = `${name}-code-host`
  const names = ['code.test', 'agent.test', 'tools.test', 'private.test']
  await docker(
    ...['run', '-d', '--name', codeHost, '--network', outer, '-p', '127.0.0.1::8080'],
    ...names.flatMap((alias) => ['--network-alias', alias]),
    ...[standInImage, 'node', '/app/stand-in.mts', 'codeHost'],
  )
  const control = `http://${(await docker('port', codeHost, '8080')).split('\n')[0]}`

  const config: DockerConfig = {
    name,
    socketPath,
    gatewayImage,
    programs: {
      signIn: standIn('signIn'),
      account: standIn('account'),
      fetch: standIn('fetch'),
      push: standIn('push'),
      agent: standIn('agent'),
      tools: standIn('tools'),
    },
    readAgent: (line) => [JSON.parse(line)],
    // Everything here has a private address, but only `private.test` is not expected to.
    hosts: { agent: ['agent.test:443'], tools: ['tools.test:443', 'private.test:443', 'localhost:8080'] },
    privateHosts: ['agent.test:443', 'tools.test:443', 'code.test:443'],
    limits: defaultLimits,
    ...defaultDockerLimits,
  }

  /** Takes away all that runners made, whatever state they left it in. */
  async function clear() {
    const labels = { 'sprout.agents': name }
    for (const { Id } of await engine.containers(labels)) await engine.removeContainer(Id).catch(() => {})
    for (const { Name } of await engine.networks(labels)) await engine.removeNetwork(Name)
    for (const { Name } of await engine.volumes(labels)) await engine.removeVolume(Name)
  }

  return {
    config,
    engine,
    codeHost,
    clear,
    /** A new repository on the code host with one branch. */
    async createRepository() {
      const path = `/acme/${randomUUID()}.git`
      const set = async (branches: Record<string, string>) => {
        await fetch(control + path, { method: 'PUT', body: JSON.stringify(branches) })
      }
      for (let tries = 0; ; tries++) {
        try {
          await set({ main: commit('a') })
          break
        } catch (error) {
          if (tries > 50) throw error
          await new Promise((resolve) => setTimeout(resolve, 200))
        }
      }
      const input: FetchInput = {
        repository: 'acme/app',
        url: `https://code.test${path}`,
        branches: [{ name: 'main', commit: commit('a') }],
        token: 'fetch-token-value',
      }
      return { input, set, branches: async () => (await (await fetch(control + path)).json()) as Record<string, string> }
    },
    /** The containers of a run, by kind. */
    async containers(run: RunId, kind: string) {
      return (await engine.containers({ 'sprout.agents': name, 'sprout.run': run, 'sprout.kind': kind })).map(({ Id }) => Id)
    },
    open: (changes: Partial<DockerConfig> = {}) => DockerRunner.open({ ...config, ...changes }),
    async close() {
      await clear()
      await docker('rm', '-f', '-v', codeHost)
      await docker('network', 'rm', outer)
    },
  }
}

export async function until<T>(what: string, read: () => Promise<T | null | undefined | false>): Promise<T> {
  const deadline = Date.now() + 60_000
  while (Date.now() < deadline) {
    const value = await read()
    if (value) return value
    await new Promise((resolve) => setTimeout(resolve, 50))
  }
  throw new Error(`Timed out waiting for ${what}.`)
}

export async function connect(runner: DockerRunner) {
  const account = randomUUID()
  const id = await runner.startSignIn(account)
  await runner.enterCode(id, signInCode)
  await until('the sign-in', async () => (await runner.signIn(id)).state === 'done')
  return account
}

export async function work(runner: DockerRunner, steps: AgentStep[], account?: string) {
  const run = randomUUID()
  await runner.startStage(run, 'work', { account: account ?? (await connect(runner)), prompt: say(steps) })
  return run
}

export const ended = (runner: DockerRunner, run: RunId) =>
  until('the work to end', async () => {
    const { work } = await runner.status(run)
    return work.state === 'ended' && work.end
  })
