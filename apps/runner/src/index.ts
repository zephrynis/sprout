/**
 * Starts the runner with Docker. So far it can only sign people in: the programs that fetch, work
 * and push come with steps 6 and 7 of docs/agents-design.md, and a supported way to install all
 * this with step 9.
 */
import { claudeHosts, claudePrograms } from './claude/programs.ts'
import { DockerRunner, type Program, defaultDockerLimits } from './docker/docker.ts'
import { defaultLimits } from './runner.ts'
import { createRunnerServer } from './server.ts'

const { env } = process
const gatewayImage = env.GATEWAY_IMAGE || 'sprout-agents-gateway'
const claudeImage = env.CLAUDE_IMAGE || 'sprout-agents-claude'

/** Ends at once with an error. Nothing can start it, because the server does not offer those calls. */
const notBuiltYet: Program = { image: gatewayImage, command: ['false'] }

const runner = await DockerRunner.open({
  name: env.SPROUT_RUNNER_NAME || 'sprout-agents',
  socketPath: env.DOCKER_SOCKET || '/var/run/docker.sock',
  gatewayImage,
  programs: { ...claudePrograms(claudeImage), fetch: notBuiltYet, push: notBuiltYet, agent: notBuiltYet, tools: notBuiltYet },
  readAgent: () => [],
  hosts: { agent: claudeHosts, tools: [] },
  privateHosts: [],
  limits: defaultLimits,
  ...defaultDockerLimits,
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
