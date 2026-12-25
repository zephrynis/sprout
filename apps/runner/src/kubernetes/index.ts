import { readFileSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { getServers } from 'node:dns'
import { setTimeout as sleep } from 'node:timers/promises'
import { z } from 'zod'
import { claudeHosts } from '../claude/programs.ts'
import { programs } from '../programs.ts'
import { claudeReader } from '../claude/output.ts'
import { defaultDockerLimits } from '../docker/docker.ts'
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
    gitImage: z.string().min(1),
    toolsImage: z.string().min(1),
    claudeImage: z.string().min(1),
    allowUnrestrictedNetwork: z.boolean(),
    allowSharedProcessLimit: z.boolean(),
    control: z.record(z.string(), z.string()),
    storage: z.strictObject({ className: z.string(), work: z.string(), clean: z.string(), account: z.string() }),
    limits: z.strictObject({ totalMinutes: minutes, silenceMinutes: minutes }),
    resources: z.strictObject({ agent: resources, tools: resources }),
    openInternet: z.boolean(),
    toolsHosts: z.array(z.string()),
    privateHosts: z.array(z.string()),
    blockedAddresses: z.array(z.string()),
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
  programs: programs({ claude: settings.claudeImage, git: settings.gitImage, tools: settings.toolsImage }),
  agentReader: claudeReader,
  openInternet: settings.openInternet,
  hosts: { agent: claudeHosts, tools: settings.toolsHosts },
  privateHosts: settings.privateHosts,
  blockedAddresses: settings.blockedAddresses,
  storage: settings.storage,
  pods: settings.pods,
  ...defaultDockerLimits,
  limits: { ...defaultLimits, totalMs: settings.limits.totalMinutes * 60_000, silenceMs: settings.limits.silenceMinutes * 60_000 },
  resources: { agent: limit(settings.resources.agent), tools: limit(settings.resources.tools) },
})

const server = createRunnerServer(runner, env.SPROUT_RUNNER_SECRET ?? '')
server.listen(Number(env.PORT || 3100), '0.0.0.0', () => console.log('The runner is listening.'))

for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.on(signal, () => {
    server.close()
    server.closeAllConnections()
    void runner.close().then(() => process.exit(0))
  })
}

// For the operator. Just after the installation the images are often still on their way, and later a
// setting of the cluster can be put right, so this goes on until all is well.
let told = ''
for (let waitMs = 15_000; ; waitMs = Math.min(waitMs * 2, 600_000)) {
  const { ready, problems } = await runner.check()
  if (ready) break
  const now = problems.join('\n')
  if (now !== told) console.error(`Agents cannot start yet:\n${now}`)
  told = now
  await sleep(waitMs)
}
console.log('Agents can start here.')
