/** Real Docker for the tests, with stand-in programs and a stand-in code host. */
import { execFile } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { type DockerConfig, DockerRunner, type Program, defaultDockerLimits } from '../../docker/docker.ts'
import { Engine } from '../../docker/engine.ts'
import { claudeReader } from '../../claude/output.ts'
import type { AgentStep } from '../../fake.ts'
import { programs } from '../../programs.ts'
import { type FetchInput, type RunId, type RunnerEvent, defaultLimits } from '../../runner.ts'
import type { ApiStep } from './stand-in.mts'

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

const realGatewayImage = 'sprout-agents-gateway:test'
export const gatewayImage = 'sprout-agents-gateway-with-names:test'
export const standInImage = 'sprout-agents-stand-in:test'
export const signInCode = 'dummy-code'
export const commit = (digit: string) => digit.repeat(40)
export const say = (steps: AgentStep[]) => JSON.stringify(steps)

const folder = (path: string) => fileURLToPath(new URL(path, import.meta.url))
export const standIn = (name: string): Program => ({ image: standInImage, command: ['node', '/app/stand-in.mts', name] })

export type World = Awaited<ReturnType<typeof createWorld>>

export async function createWorld() {
  const name = `sprout-test-${randomUUID().slice(0, 8)}`
  await docker('build', '-q', '-t', realGatewayImage, '--target', 'gateway', folder('../../..'))
  await docker('build', '-q', '-t', gatewayImage, '--target', 'gateway', folder('.'))
  await docker('build', '-q', '-t', standInImage, '--target', 'stand-in', folder('.'))
  const address = process.env.DOCKER_HOST ?? (await docker('context', 'inspect', '--format', '{{.Endpoints.docker.Host}}'))
  const socketPath = address.replace(/^(unix|npipe):\/\//, '')
  const engine = new Engine(socketPath)

  // Made here as the runner makes it, because the code host needs its address. The gateways can
  // reach nothing else on it, so the code host listens on the host's side. See names.mjs.
  const outer = `${name}-outer`
  const isolated = ['--ipv6=false', '-o', 'com.docker.network.bridge.enable_icc=false']
  await docker('network', 'create', ...isolated, '--label', `sprout.agents=${name}`, outer)
  const codeHostAddress = await docker('network', 'inspect', outer, '--format', '{{(index .IPAM.Config 0).Gateway}}')
  const codeHost = `${name}-code-host`
  const command = ['node', '/app/stand-in.mts']
  await docker('run', '-d', '--name', codeHost, '--network', 'host', standInImage, ...command, 'codeHost', codeHostAddress)
  /** Reads the branches of a repository there, after changing them if some are given. */
  const control = async (path: string, branches?: Record<string, string>) => {
    const url = `http://${codeHostAddress}:8080${path}`
    return JSON.parse(await docker('exec', codeHost, ...command, 'control', url, JSON.stringify(branches ?? {}))) as Record<string, string>
  }

  const config: DockerConfig = {
    name,
    socketPath,
    gatewayImage,
    programs: {
      signIn: { subscription: standIn('signIn'), console: standIn('signIn') },
      account: standIn('account'),
      signOut: standIn('signOut'),
      clear: standIn('clear'),
      changes: standIn('changes'),
      fetch: standIn('fetch'),
      check: standIn('check'),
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
    // Everything here has a private address, but only `private.test` is not expected to.
    hosts: { agent: ['agent.test:443'], tools: ['tools.test:443', 'private.test:443', 'localhost:8080'] },
    privateHosts: ['agent.test:443', 'tools.test:443', 'code.test:443'],
    openInternet: true,
    blockedAddresses: [],
    limits: defaultLimits,
    ...defaultDockerLimits,
  }

  /** Takes away all that runners made, whatever state they left it in. */
  async function clear(installation = name) {
    const labels = { 'sprout.agents': installation }
    for (const { Id } of await engine.containers(labels)) await engine.removeContainer(Id).catch(() => {})
    for (const { Name } of await engine.networks(labels)) if (Name !== outer) await engine.removeNetwork(Name)
    for (const { Name } of await engine.volumes(labels)) await engine.removeVolume(Name)
  }

  return {
    config,
    engine,
    codeHostAddress,
    clear,
    /** A new repository on the code host with one branch. */
    async createRepository() {
      const path = `/acme/${randomUUID()}.git`
      const set = async (branches: Record<string, string>) => {
        await control(path, branches)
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
      return { input, set, branches: () => control(path) }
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

/** The port of the hosts that real programs talk to. The stand-ins have 443. */
const tlsPort = 8443

/** Dummy credentials, as Claude Code keeps those of a plan. */
export const claudeCredentials = (secret: string) => ({
  claudeAiOauth: {
    accessToken: secret,
    refreshToken: `${secret}-refresh`,
    expiresAt: 1_900_000_000_000,
    refreshTokenExpiresAt: 1_910_000_000_000,
    scopes: ['user:inference', 'user:profile'],
    subscriptionType: 'max',
  },
})

/**
 * Real git, Claude Code and command server, as they are installed. Only the hosts they talk to are
 * stand-ins, and the images for git and Claude Code trust the certificate of those.
 */
export async function useRealPrograms(world: World) {
  const { name, socketPath: _socketPath } = world.config
  for (const target of ['git', 'tools', 'claude']) {
    await docker('build', '-q', '-t', `sprout-agents-${target}:test`, '--target', target, folder('../../..'))
  }
  const images = { git: 'sprout-agents-git-with-names:test', tools: 'sprout-agents-tools:test', claude: 'sprout-agents-claude-with-names:test' }
  for (const target of ['git', 'claude'] as const) await docker('build', '-q', '-t', images[target], '--target', target, folder('.'))
  const host = `${name}-tls-host`
  await docker('run', '-d', '--name', host, '--network', 'host', standInImage, 'node', '/app/stand-in.mts', 'tlsHost', world.codeHostAddress)
  await until('the stand-in hosts', async () => (await docker('logs', host)).includes('ready'))

  const config: Partial<DockerConfig> = {
    programs: { ...programs(images), signIn: world.config.programs.signIn },
    agentReader: claudeReader,
    hosts: { agent: [`anthropic.test:${tlsPort}`], tools: ['tools.test:443'] },
    privateHosts: [`anthropic.test:${tlsPort}`, `code.test:${tlsPort}`],
  }
  const secret = 'dummy-credential-value'
  return {
    images,
    config,
    secret,
    /** What the hosts printed: every request to them. */
    seen: () => docker('logs', host),
    /** Makes a bare repository on the code host with a script that starts in a working copy of it. */
    async createRepository(script: string) {
      const path = `acme/${randomUUID()}.git`
      const setUp = [
        `git init -q --bare -b main /repos/${path}`,
        `git init -q -b main /tmp/${path} && cd /tmp/${path}`,
        'git config user.name Ada && git config user.email ada@example.com',
        script,
        `git push -q /repos/${path} --all`,
      ]
      await docker('exec', host, 'sh', '-ec', setUp.join('\n'))
      const commit = await docker('exec', host, 'git', '-C', `/repos/${path}`, 'rev-parse', 'main')
      const input: FetchInput = {
        repository: 'acme/app',
        url: `https://code.test:${tlsPort}/${path}`,
        branches: [{ name: 'main', commit }],
        token: 'fetch-token-value',
      }
      return { input, path, shell: (command: string) => docker('exec', '-w', `/repos/${path}`, host, 'sh', '-ec', command) }
    },
    /** An account that Claude Code takes for signed in. */
    async connect(runner: DockerRunner) {
      const account = randomUUID()
      await runner.cancelSignIn(await runner.startSignIn(account, 'subscription'))
      const write = `umask 077; echo '${JSON.stringify(claudeCredentials(secret))}' > /claude/.credentials.json`
      await docker('run', '--rm', '--network', 'none', '-u', '1000:3000', '-v', `${name}-account-${account}:/claude`, images.claude, 'sh', '-c', write)
      return account
    },
    prompt: (steps: ApiStep[], text = 'Go') => `${text} <steps>${JSON.stringify(steps)}</steps>`,
    close: () => docker('rm', '-f', '-v', host),
  }
}

export async function readAll(runner: DockerRunner, run: RunId, options?: { follow?: boolean }) {
  const events: RunnerEvent[] = []
  for await (const event of runner.events(run, 0, options)) events.push(event)
  return events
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
  const id = await runner.startSignIn(account, 'subscription')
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
