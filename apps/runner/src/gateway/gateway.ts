/**
 * The only way out for the containers of one private network. Each may go to the hosts on its list, or
 * to all of the public internet. What is encrypted passes through as it is, so of that it sees names
 * and never contents. It also takes the agent's requests.
 *
 * It runs in a container of its own, has no credential but the passwords it checks, and uses
 * nothing beyond Node. The runner reads what it prints and writes answers to its standard input,
 * so nothing on the network can answer a request.
 */
import { createHash, randomUUID, timingSafeEqual } from 'node:crypto'
import { lookup } from 'node:dns/promises'
import { type IncomingMessage, type ServerResponse, createServer, request as send } from 'node:http'
import { connect, isIPv4 } from 'node:net'
import { createInterface } from 'node:readline'
import { setTimeout as sleep } from 'node:timers/promises'
import { isNotPublic, rangesOf } from './addresses.ts'
import { reaches } from './reach.ts'
import { DropBox } from './drop-box.ts'

export interface Grant {
  name: string
  password: string
  /** As `name:port`. */
  hosts: string[]
  /** May also reach every other host, if that has a public address. */
  internet: boolean
  /** May send plain HTTP requests too, which the gateway passes on one by one. */
  plain: boolean
  dropBox: boolean
}

export interface GatewayConfig {
  /** One for each container that may use the gateway. */
  grants: Grant[]
  /** Hosts, as `name:port`, that may have a private address. That only counts for who has them on its list. */
  privateHosts: string[]
  /** Addresses and ranges that are not part of the internet here, though they look public. */
  blockedAddresses: string[]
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
  freshBranchesOnly?: true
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

/** With the machine this runs on, which Kubernetes tells. What listens there is not meant for repository code. */
const isBlocked = rangesOf([...config.blockedAddresses, ...[process.env.HOST_ADDRESS ?? ''].filter(isIPv4)])

/**
 * The address to connect to for this target, as `name:port`. Whoever asks has to connect to exactly
 * that address and not look the name up again, because it can lead elsewhere a moment later.
 */
async function addressFor(grant: Grant, target: string): Promise<{ address: string; port: number } | 'refused' | 'private'> {
  const isListed = grant.hosts.includes(target)
  // On a list only an exact match counts, so that needs no further checks.
  if (!isListed && !(grant.internet && /^[a-z0-9_][a-z0-9._-]*:\d{1,5}$/.test(target))) return 'refused'
  const colon = target.lastIndexOf(':')
  // This also turns other ways to write an address, such as 2130706433, into the usual one.
  const { address } = await lookup(target.slice(0, colon), { family: 4 })
  const mayBePrivate = isListed && config.privateHosts.includes(target)
  if (!mayBePrivate && (isNotPublic(address) || (!isListed && isBlocked(address)))) return 'private'
  return { address, port: Number(target.slice(colon + 1)) }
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
  const { ok, message, freshBranchesOnly } = entry.answer
  response.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({ ok, message, freshBranchesOnly }))
}

/** Meant for the connection to the gateway, or for the gateway itself. */
const ownHeaders = ['connection', 'keep-alive', 'proxy-connection', 'proxy-authorization', 'proxy-authenticate', 'upgrade', 'te', 'trailer', 'expect']

/** The headers to pass on, as pairs in one list. Transfer-Encoding stays, because it says how Node has to send the body. */
function passedOn({ rawHeaders, headers }: IncomingMessage, ...without: string[]) {
  const named = (headers.connection ?? '').toLowerCase().split(',').map((name) => name.trim())
  const dropped = new Set([...ownHeaders, ...without, ...named.filter((name) => name !== 'transfer-encoding' && name !== 'content-length')])
  return rawHeaders.filter((_, i) => !dropped.has(rawHeaders[i - (i % 2)].toLowerCase()))
}

/** A plain HTTP request to somewhere else. Redirects are left to whoever asked, so each address is checked. */
async function passOn(request: IncomingMessage, response: ServerResponse) {
  const grant = grantOf(request.headers['proxy-authorization'])
  const url = URL.parse(request.url ?? '')
  const target = url ? `${url.hostname}:${url.port || 80}` : ''
  const refuse = (status: number, result: ConnectResult, headers = {}) => {
    printConnect(target, grant?.name ?? null, result)
    if (response.headersSent) response.destroy()
    else response.writeHead(status, { ...headers, Connection: 'close' }).end()
  }
  if (!grant) return refuse(407, 'refused', { 'Proxy-Authenticate': 'Basic' })
  if (!grant.plain || url?.protocol !== 'http:') return refuse(403, 'refused')
  try {
    const to = await addressFor(grant, target)
    if (typeof to === 'string') return refuse(403, to)
    const socket = connect({ host: to.address, port: to.port, timeout: 15_000 })
    socket.on('timeout', () => socket.destroy(new Error('Timed out')))
    socket.on('connect', () => {
      socket.setTimeout(0)
      printConnect(target, grant.name, 'allowed')
    })
    const out = send({
      createConnection: () => socket,
      method: request.method,
      path: `${url.pathname}${url.search}`,
      headers: ['Host', url.host, 'Connection', 'close', ...passedOn(request, 'host')],
    })
    let isAnswered = false
    const fail = () => {
      if (isAnswered) return void response.destroy()
      isAnswered = true
      refuse(502, 'failed')
    }
    out.on('error', fail)
    out.on('response', (answer) => {
      if (isAnswered) return void answer.destroy()
      try {
        response.writeHead(answer.statusCode ?? 502, answer.statusMessage, passedOn(answer))
      } catch {
        // Something in there that Node does not send.
        return void out.destroy(new Error('Not a proper answer'))
      }
      isAnswered = true
      answer.on('error', fail)
      answer.pipe(response)
    })
    request.on('error', () => out.destroy())
    response.on('close', () => out.destroy())
    request.pipe(out)
  } catch {
    refuse(502, 'failed')
  }
}

const server = createServer((request, response) => {
  const path = request.url ?? ''
  if (!path.startsWith('/')) return void passOn(request, response)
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
  try {
    const to = await addressFor(grant, target)
    if (typeof to === 'string') return refuse('403 Forbidden', to)
    const out = connect({ host: to.address, port: to.port, timeout: 15_000 })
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
