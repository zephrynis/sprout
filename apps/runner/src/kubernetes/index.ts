/**
 * Starts the runner in a Kubernetes cluster, set up by charts/sprout. As with `../index.ts` it can
 * only sign people in so far: the programs that fetch, work and push come with steps 6 and 7 of
 * docs/agents-design.md.
 */
import { readFileSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { getServers } from 'node:dns'
import { z } from 'zod'
import { claudeHosts, claudePrograms } from '../claude/programs.ts'
import { type Program, defaultDockerLimits } from '../docker/docker.ts'
import { defaultLimits } from '../runner.ts'
import { createRunnerServer } from '../server.ts'
import { KubernetesRunner } from './kubernetes.ts'

const { env } = process
const megabyte = 1024 * 1024

const minutes = z.number().positive()
const resources = z.strictObject({ memoryMb: z.int().positive(), cpus: z.number().positive() })
/** The chart writes this from its values, so a mistake in them ends up here. */
const settings = z
  .strictObject({
    gatewayImage: z.string().min(1),
    claudeImage: z.string().min(1),
    allowUnrestrictedNetwork: z.boolean(),
    allowSharedProcessLimit: z.boolean(),
    control: z.record(z.string(), z.string()),
    storage: z.strictObject({ className: z.string(), work: z.string(), clean: z.string(), account: z.string() }),
    limits: z.strictObject({ totalMinutes: minutes, silenceMinutes: minutes }),
    resources: z.strictObject({ agent: resources, tools: resources }),
    toolsHosts: z.array(z.string()),
    privateHosts: z.array(z.string()),
    pods: z.strictObject({
      imagePullPolicy: z.string(),
      imagePullSecrets: z.array(z.object({ name: z.string() })),
      runtimeClassName: z.string(),
      nodeSelector: z.record(z.string(), z.string()),
      tolerations: z.array(z.object({}).loose()),
    }),
  })
  .parse(JSON.parse(env.SPROUT_RUNNER_SETTINGS ?? ''))

const account = '/var/run/secrets/kubernetes.io/serviceaccount'
const host = env.KUBERNETES_SERVICE_HOST
const port = env.KUBERNETES_SERVICE_PORT || '443'
if (!host) throw new Error('This has to run in a Kubernetes cluster.')

/** Ends at once with an error. Nothing can start it, because the server does not offer those calls. */
const notBuiltYet: Program = { image: settings.gatewayImage, command: ['false'] }
const limit = ({ memoryMb, cpus }: z.infer<typeof resources>) => ({ memory: memoryMb * megabyte, cpus })

const runner = await KubernetesRunner.open({
  name: env.SPROUT_RUNNER_NAME || 'sprout-agents',
  cluster: {
    url: `https://${host.includes(':') ? `[${host}]` : host}:${port}`,
    ca: readFileSync(`${account}/ca.crt`, 'utf8'),
    token: async () => (await readFile(`${account}/token`, 'utf8')).trim(),
    namespace: readFileSync(`${account}/namespace`, 'utf8').trim(),
  },
  // The name server as this pod knows it, which is the cluster's.
  clusterAddresses: [`${host}:${port}`, ...getServers().map((server) => (/:\d+$/.test(server) && !server.includes('::') ? server : `${server}:53`))],
  control: settings.control,
  allowUnrestrictedNetwork: settings.allowUnrestrictedNetwork,
  allowSharedProcessLimit: settings.allowSharedProcessLimit,
  gatewayImage: settings.gatewayImage,
  programs: { ...claudePrograms(settings.claudeImage), fetch: notBuiltYet, push: notBuiltYet, agent: notBuiltYet, tools: notBuiltYet },
  readAgent: () => [],
  hosts: { agent: claudeHosts, tools: settings.toolsHosts },
  privateHosts: settings.privateHosts,
  storage: settings.storage,
  pods: settings.pods,
  ...defaultDockerLimits,
  limits: { ...defaultLimits, totalMs: settings.limits.totalMinutes * 60_000, silenceMs: settings.limits.silenceMinutes * 60_000 },
  resources: { agent: limit(settings.resources.agent), tools: limit(settings.resources.tools) },
})

const server = createRunnerServer(runner, env.SPROUT_RUNNER_SECRET ?? '')
server.listen(Number(env.PORT || 3100), '0.0.0.0', () => console.log('The runner is listening.'))

const { problems } = await runner.check()
for (const problem of problems) console.error(problem)

for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.on(signal, () => {
    server.close()
    server.closeAllConnections()
    void runner.close().then(() => process.exit(0))
  })
}
