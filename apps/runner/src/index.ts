/**
 * Starts the runner with Docker. A supported way to install all this comes with step 9 of
 * docs/agents-design.md.
 */
import { networkInterfaces } from 'node:os'
import { claudeHosts } from './claude/programs.ts'
import { claudeReader } from './claude/output.ts'
import { DockerRunner, type Resources, defaultDockerLimits } from './docker/docker.ts'
import { programs } from './programs.ts'
import { defaultLimits } from './runner.ts'
import { createRunnerServer } from './server.ts'

const { env } = process

/** Stops here if a limit is set but makes no sense, rather than running without it. */
function positive(name: string, otherwise: number) {
  const value = env[name] ? Number(env[name]) : otherwise
  if (!(value > 0 && Number.isFinite(value))) throw new Error(`${name} must be a number above 0.`)
  return value
}
const minutes = (name: string, otherwise: number) => positive(name, otherwise / 60_000) * 60_000
const megabyte = 1024 * 1024
const resources = (name: string, { memory, cpus }: Resources): Resources => ({
  memory: Math.round(positive(`${name}_MEMORY_MB`, memory / megabyte)) * megabyte,
  cpus: positive(`${name}_CPUS`, cpus),
})
/** Hosts as `name:port`, with commas in between. */
const hosts = (name: string, otherwise: string[]) => env[name]?.split(',').map((host) => host.trim()).filter(Boolean) ?? otherwise
/** This machine's own, which can be public. Only right where the runner is not in a container itself. */
const ownAddresses = Object.values(networkInterfaces()).flatMap((all = []) => all.filter(({ family }) => family === 'IPv4').map(({ address }) => address))
if (!['', 'open', 'listed'].includes(env.TOOLS_NETWORK ?? '')) throw new Error('TOOLS_NETWORK must be open or listed.')

const runner = await DockerRunner.open({
  name: env.SPROUT_RUNNER_NAME || 'sprout-agents',
  socketPath: env.DOCKER_SOCKET || '/var/run/docker.sock',
  gatewayImage: env.GATEWAY_IMAGE || 'sprout-agents-gateway',
  programs: programs({
    claude: env.CLAUDE_IMAGE || 'sprout-agents-claude',
    git: env.GIT_IMAGE || 'sprout-agents-git',
    tools: env.TOOLS_IMAGE || 'sprout-agents-tools',
  }),
  agentReader: claudeReader,
  // Whatever the tools can reach can also receive data. See section 10 of docs/agents-design.md.
  openInternet: env.TOOLS_NETWORK !== 'listed',
  hosts: { agent: claudeHosts, tools: hosts('TOOLS_HOSTS', ['registry.npmjs.org:443']) },
  privateHosts: hosts('PRIVATE_HOSTS', []),
  blockedAddresses: [...hosts('BLOCKED_ADDRESSES', []), ...ownAddresses],
  ...defaultDockerLimits,
  limits: {
    ...defaultLimits,
    totalMs: minutes('RUN_MINUTES', defaultLimits.totalMs),
    silenceMs: minutes('SILENT_MINUTES', defaultLimits.silenceMs),
    turns: Math.round(positive('MAX_TURNS', defaultLimits.turns)),
  },
  resources: {
    agent: resources('AGENT', defaultDockerLimits.resources.agent),
    tools: resources('TOOLS', defaultDockerLimits.resources.tools),
  },
})

const server = createRunnerServer(runner, env.SPROUT_RUNNER_SECRET ?? '')
// Whoever reaches this port and knows the secret can use everyone's sign-in, so other machines only on request.
server.listen(Number(env.PORT || 3100), env.HOST || '127.0.0.1', () => console.log('The runner is listening.'))

const { problems } = await runner.check()
for (const problem of problems) console.error(problem)

for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.on(signal, () => {
    server.close()
    server.closeAllConnections()
    void runner.close().then(() => process.exit(0))
  })
}
