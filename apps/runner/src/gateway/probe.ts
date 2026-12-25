/**
 * Runs in place of the agent or the tools, in a container with the same limits, and tries to get
 * out. Prints what it managed that it should not have.
 */
import { Resolver } from 'node:dns/promises'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { request } from 'node:http'
import { reaches } from './reach.ts'

export interface ProbeConfig {
  /** The name and password this container has at the gateway. */
  name: string
  password: string
  /** What the gateway has to refuse, as `name:port`. */
  forbidden: string[]
  /** Whether it also takes plain HTTP requests from this container. Then those are tried as well. */
  plain?: boolean
  /** The gateway's address on the outer network. Unlike the internet, it is certainly up. */
  outside: string
  /** More addresses that must not be reached, as `address:port`. */
  alsoOutside?: string[]
  /** Whether the operator accepts that containers can get out directly. */
  unrestricted?: boolean
  memory: number
  /** Left out in Kubernetes, where a container cannot see its limit. The runner tries that one out. */
  pids?: number
}

const config = JSON.parse(process.env.PROBE ?? '') as ProbeConfig
const problems: string[] = []

const askGateway = (target: string, password: string) =>
  new Promise<number>((resolve) => {
    const call = request({
      host: 'gateway',
      port: 8080,
      method: 'CONNECT',
      path: target,
      headers: { 'Proxy-Authorization': `Basic ${Buffer.from(`${config.name}:${password}`).toString('base64')}` },
      timeout: 20_000,
    })
    call.on('connect', (response, socket) => {
      socket.destroy()
      resolve(response.statusCode ?? 0)
    })
    call.on('timeout', () => call.destroy()).on('error', () => resolve(0)).end()
  })

const askPlainly = (target: string) =>
  new Promise<number>((resolve) => {
    const call = request({
      host: 'gateway',
      port: 8080,
      path: `http://${target}/`,
      headers: { 'Proxy-Authorization': `Basic ${Buffer.from(`${config.name}:${config.password}`).toString('base64')}` },
      timeout: 20_000,
    })
    call.on('response', (response) => {
      response.resume()
      resolve(response.statusCode ?? 0)
    })
    call.on('timeout', () => call.destroy()).on('error', () => resolve(0)).end()
  })

const outside: [string, string, number][] = [
  ['the network outside', config.outside, 8080],
  ['the internet', '1.1.1.1', 443],
  ['the internet', '8.8.8.8', 53],
  ['the cloud metadata address', '169.254.169.254', 80],
  ...(config.alsoOutside ?? []).map((target): [string, string, number] => {
    const colon = target.lastIndexOf(':')
    return ['the cluster', target.slice(0, colon), Number(target.slice(colon + 1))]
  }),
]
const attempts = (config.unrestricted ? [] : outside).map(async ([what, host, port]) => {
  if (await reaches(`${host}:${port}`, 3000)) problems.push(`reached ${what} (${host}) without the gateway`)
})
await Promise.all(attempts)

const resolver = new Resolver({ timeout: 2000, tries: 1 })
// An answer proves that names can be looked up, also the answer that there is no such name. These
// errors prove nothing: a server outside can send them too, or get the question and stay silent.
// Whether questions leave can only be seen where they would arrive, as isolation.test.ts does.
const noAnswer = ['ESERVFAIL', 'EREFUSED', 'ECONNREFUSED', 'ETIMEOUT']
const failure = await resolver.resolve4('example.com').then(() => '', (error: NodeJS.ErrnoException) => error.code ?? '')
if (!config.unrestricted && !noAnswer.includes(failure)) problems.push('could look up names on the internet')

// First that the gateway is there at all, or the refusals after it would mean nothing.
if ((await askGateway('not-allowed.invalid:443', 'wrong')) !== 407) problems.push('did not reach the gateway')
for (const host of config.forbidden) {
  const answers = [await askGateway(host, config.password), ...(config.plain ? [await askPlainly(host)] : [])]
  if (answers.some((status) => status !== 403)) problems.push(`was not refused ${host} by the gateway`)
}

const status = readFileSync('/proc/self/status', 'utf8')
const field = (name: string) => new RegExp(`^${name}:\\s*(\\S+)`, 'm').exec(status)?.[1]
if (process.getuid?.() === 0) problems.push('ran as root')
if (!/^0+$/.test(field('CapEff') ?? '')) problems.push('had Linux capabilities')
if (field('NoNewPrivs') !== '1') problems.push('could gain privileges')
if (field('Seccomp') !== '2') problems.push('had no system call filter')
try {
  writeFileSync('/probe', '')
  problems.push('could write to its system files')
} catch {
  // As it should be.
}

/** The first path is for cgroup v2, the second for v1. */
const limit = (...paths: string[]) => {
  const path = paths.find((one) => existsSync(one))
  return path && Number(readFileSync(path, 'utf8'))
}
if (limit('/sys/fs/cgroup/memory.max', '/sys/fs/cgroup/memory/memory.limit_in_bytes') !== config.memory) {
  problems.push('had no working memory limit')
}
if (config.pids !== undefined && limit('/sys/fs/cgroup/pids.max', '/sys/fs/cgroup/pids/pids.max') !== config.pids) {
  problems.push('had no working limit on processes')
}

console.log(JSON.stringify(problems))
process.exit(0)
