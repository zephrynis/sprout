/**
 * The only way out for the containers of one private network. It passes encrypted bytes on to
 * listed hosts, so it sees names and never contents. It also takes the agent's requests.
 *
 * It runs in a container of its own, has no credential but the passwords it checks, and uses
 * nothing beyond Node. The runner reads what it prints and writes answers to its standard input,
 * so nothing on the network can answer a request.
 */
import { createHash, randomUUID, timingSafeEqual } from 'node:crypto'
import { lookup } from 'node:dns/promises'
import { type IncomingMessage, type ServerResponse, createServer } from 'node:http'
import { BlockList, connect } from 'node:net'
import { createInterface } from 'node:readline'
import { setTimeout as sleep } from 'node:timers/promises'
import { reaches } from './reach.ts'
import { DropBox } from './drop-box.ts'

export interface GatewayConfig {
  /** One for each container that may use the gateway. */
  grants: { name: string; password: string; hosts: string[]; dropBox: boolean }[]
  /** Hosts, as `name:port`, that may have a private address. */
  privateHosts: string[]
  /**
   * Only for Kubernetes, as `address:port`. The gateway is ready once it has reached this, which the
   * other pods must not. So it is shown to be there from a pod that may: see `control.ts`.
   */
  control?: string
}

type ConnectResult = 'allowed' | 'refused' | 'private' | 'failed'

/** What the gateway prints, one on each line. */
export type GatewayLine =
  | { ready: true }
  /** `ask` is whatever was sent. Nothing about it was checked. */
  | { request: { id: string; ask: unknown } }
  | { connect: string; by: string | null; result: ConnectResult }

/** What the gateway reads, one on each line. */
export interface GatewayAnswer {
  id: string
  ok: boolean
  message: string
}

const maxRequestBytes = 5_000_000
/** Repository code can send requests too, and each of them ends up in a log on the host's disk. */
const maxTotalBytes = 50_000_000
const maxRequests = 1000
const maxConnectLines = 2000
const pollMs = 25_000

const config = JSON.parse(process.env.GATEWAY ?? '') as GatewayConfig

/** Where commits wait to be checked. Only this container can write there. */
const box = config.grants.some(({ dropBox }) => dropBox) ? new DropBox({ folder: '/drop' }) : null

const print = (line: GatewayLine) => process.stdout.write(`${JSON.stringify(line)}\n`)

let connectLines = 0
function printConnect(target: string, by: string | null, result: ConnectResult) {
  if (connectLines++ < maxConnectLines) print({ connect: target.slice(0, 300), by, result })
}

/** Every IPv4 range that is not the public internet. IPv6 is not used at all. */
const notPublic = new BlockList()
for (const range of [
  '0.0.0.0/8',
  '10.0.0.0/8',
  '100.64.0.0/10',
  '127.0.0.0/8',
  '169.254.0.0/16',
  '172.16.0.0/12',
  '192.0.0.0/24',
  '192.0.2.0/24',
  '192.88.99.0/24',
  '192.168.0.0/16',
  '198.18.0.0/15',
  '198.51.100.0/24',
  '203.0.113.0/24',
  '224.0.0.0/3',
]) {
  const [address, bits] = range.split('/')
  notPublic.addSubnet(address, Number(bits), 'ipv4')
}

const hash = (text: string) => createHash('sha256').update(text).digest()

function grantOf(header: string | undefined) {
  const [, encoded] = /^Basic ([\w+/=]+)$/i.exec(header ?? '') ?? []
  if (!encoded) return null
  const [name, ...password] = Buffer.from(encoded, 'base64').toString().split(':')
  const grant = config.grants.find((one) => one.name === name)
  return grant && timingSafeEqual(hash(password.join(':')), hash(grant.password)) ? grant : null
}

const requests = new Map<string, { answer: GatewayAnswer | null; waiting: Set<() => void> }>()
let totalBytes = 0

async function takeRequest(request: IncomingMessage, response: ServerResponse) {
  const chunks: Buffer[] = []
  let size = 0
  for await (const chunk of request as AsyncIterable<Buffer>) {
    size += chunk.length
    totalBytes += chunk.length
    if (size > maxRequestBytes || totalBytes > maxTotalBytes) return response.writeHead(413, { Connection: 'close' }).end()
    chunks.push(chunk)
  }
  let ask: unknown
  try {
    ask = JSON.parse(Buffer.concat(chunks).toString())
  } catch {
    return response.writeHead(400).end()
  }
  if (requests.size >= maxRequests) return response.writeHead(429).end()
  const id = randomUUID()
  // From here on the commits belong to this request, and what names them is of no more use to anyone.
  const claimed = box?.claim(ask, id) ?? null
  if (claimed === null) return response.writeHead(400).end()
  requests.set(id, { answer: null, waiting: new Set() })
  print({ request: { id, ask: claimed } })
  response.writeHead(201, { 'Content-Type': 'application/json' }).end(JSON.stringify({ id }))
}

/** 204 if there is no answer after a while. The caller then asks again. */
async function giveAnswer(id: string, response: ServerResponse) {
  const entry = requests.get(id)
  if (!entry) return response.writeHead(404).end()
  if (!entry.answer) {
    await new Promise<void>((resolve) => {
      const done = () => {
        clearTimeout(timer)
        entry.waiting.delete(done)
        resolve()
      }
      const timer = setTimeout(done, pollMs)
      entry.waiting.add(done)
      response.once('close', done)
    })
  }
  if (!entry.answer) return response.writeHead(204).end()
  const { ok, message } = entry.answer
  response.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({ ok, message }))
}

const server = createServer((request, response) => {
  const path = request.url ?? ''
  // An absolute address is a plain HTTP request to pass on, which is never done.
  if (!path.startsWith('/')) {
    printConnect(path.split('?')[0], null, 'refused')
    response.writeHead(403).end()
    return
  }
  if (!grantOf(request.headers.authorization)?.dropBox) {
    response.writeHead(401).end()
    return
  }
  const [, id] = /^\/requests\/([\w-]+)$/.exec(path) ?? []
  if (request.method === 'POST' && path === '/requests') takeRequest(request, response).catch(() => response.destroy())
  else if (request.method === 'POST' && path === '/bundles' && box) void box.receive(request, response)
  else if (request.method === 'GET' && id) void giveAnswer(id, response)
  else response.writeHead(404).end()
})
server.maxConnections = 512

server.on('connect', async (request, socket, head) => {
  socket.on('error', () => {})
  const target = (request.url ?? '').toLowerCase()
  const grant = grantOf(request.headers['proxy-authorization'])
  const refuse = (status: string, result: ConnectResult, header = '') => {
    printConnect(target, grant?.name ?? null, result)
    socket.end(`HTTP/1.1 ${status}\r\n${header}Content-Length: 0\r\nConnection: close\r\n\r\n`)
  }
  // Git and curl send their password only once they are asked for it this way.
  if (!grant) return refuse('407 Proxy Authentication Required', 'refused', 'Proxy-Authenticate: Basic\r\n')
  // Only an exact match counts, so the target needs no further checks.
  if (!grant.hosts.includes(target)) return refuse('403 Forbidden', 'refused')

  const colon = target.lastIndexOf(':')
  try {
    // The address that was checked is the one connected to, so the name cannot change in between.
    const { address } = await lookup(target.slice(0, colon), { family: 4 })
    if (notPublic.check(address) && !config.privateHosts.includes(target)) return refuse('403 Forbidden', 'private')
    const out = connect({ host: address, port: Number(target.slice(colon + 1)), timeout: 15_000 })
    let connected = false
    out.on('timeout', () => out.destroy(new Error('Timed out')))
    out.on('error', () => connected || refuse('502 Bad Gateway', 'failed'))
    out.on('close', () => connected && socket.destroy())
    socket.on('close', () => out.destroy())
    out.on('connect', () => {
      connected = true
      out.setTimeout(0)
      printConnect(target, grant.name, 'allowed')
      socket.write('HTTP/1.1 200 OK\r\n\r\n')
      out.write(head)
      out.pipe(socket)
      socket.pipe(out)
    })
  } catch {
    refuse('502 Bad Gateway', 'failed')
  }
})

createInterface({ input: process.stdin }).on('line', (line) => {
  const answer = JSON.parse(line) as GatewayAnswer
  const entry = requests.get(answer.id)
  if (!entry || entry.answer) return
  entry.answer = answer
  box?.release(answer.id)
  for (const done of [...entry.waiting]) done()
})

server.listen(8080, '0.0.0.0', async () => {
  while (config.control && !(await reaches(config.control))) await sleep(200)
  print({ ready: true })
})
