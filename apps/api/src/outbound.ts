/**
 * The one way Sprout calls an outside service whose address someone typed in, such as a
 * self-hosted Forgejo. It stops those addresses being used to reach things only the server
 * can: other machines on its network, itself, or a cloud provider's metadata service.
 *
 * The host name is resolved here and the connection is made to the address that was checked,
 * so a name that changes between the check and the connection gains nothing. Built-in `fetch`
 * offers no such hook, hence `node:https`.
 */
import { lookup as dnsLookup } from 'node:dns/promises'
import { type IncomingHttpHeaders, request as httpRequest } from 'node:http'
import { request as httpsRequest } from 'node:https'
import { BlockList, isIP, isIPv4 } from 'node:net'

const TIMEOUT_MS = 10_000
const MAX_RESPONSE_BYTES = 5 * 1024 * 1024
const MAX_REDIRECTS = 3

/** Which addresses a request may go to. */
export interface OutboundTarget {
  /** The only origins credentials may be sent to, e.g. `https://api.github.com`. */
  origins: string[]
  /** Allows private network addresses and plain http. An administrator's choice, per integration. */
  allowPrivateNetwork: boolean
}

export interface OutboundRequest {
  method?: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE'
  headers?: Record<string, string>
  body?: string
  timeoutMs?: number
  maxBytes?: number
  /** Keeps only about this much of the end of the answer, for logs. `maxBytes` still limits what is read. */
  keepEnd?: number
  /**
   * Follows a redirect to any other address, for hosts that keep large files elsewhere. That one gets none
   * of the headers, so no credentials, and which networks may be reached stays the same.
   */
  followElsewhere?: boolean
}

export interface OutboundResponse {
  status: number
  headers: IncomingHttpHeaders
  body: Buffer
}

/** The request could not be made or finished. The message is safe to show: it never quotes the response. */
export class OutboundError extends Error {
  /** True when the server may have received the request and acted on it, even though no answer came back. */
  readonly mayHaveArrived: boolean

  constructor(message: string, mayHaveArrived = false) {
    super(message)
    this.mayHaveArrived = mayHaveArrived
  }
}

type Address = { address: string; family: number }
export type Resolver = (hostname: string) => Promise<Address[]>

const systemResolver: Resolver = (hostname) => dnsLookup(hostname, { all: true })

// ---------------------------------------------------------------------------
// Addresses

function blockList(subnets: string[]) {
  const list = new BlockList()
  for (const subnet of subnets) {
    const [network, prefix] = subnet.split('/')
    list.addSubnet(network, Number(prefix), isIPv4(network) ? 'ipv4' : 'ipv6')
  }
  return list
}

/** Never reachable: there is no good reason to, and cloud metadata services live here. */
const FORBIDDEN_V4 = blockList([
  '0.0.0.0/8', // "this host"
  '169.254.0.0/16', // link-local, including cloud metadata
  '100.100.100.200/32', // Alibaba Cloud metadata
  '224.0.0.0/4', // multicast
  '255.255.255.255/32', // broadcast
])
/** Reachable only when an administrator allows a private network address. */
const PRIVATE_V4 = blockList([
  '10.0.0.0/8',
  '100.64.0.0/10', // carrier-grade NAT
  '127.0.0.0/8',
  '172.16.0.0/12',
  '192.0.0.0/24',
  '192.0.2.0/24', // documentation
  '192.88.99.0/24',
  '192.168.0.0/16',
  '198.18.0.0/15', // benchmarking
  '198.51.100.0/24', // documentation
  '203.0.113.0/24', // documentation
  '240.0.0.0/4', // reserved
])
const FORBIDDEN_V6 = blockList([
  '::/128',
  'fe80::/10', // link-local
  'fec0::/10', // the old site-local range
  'ff00::/8', // multicast
  'fd00:ec2::254/128', // AWS metadata
])
/** Everything in public use is inside this range. */
const GLOBAL_V6 = blockList(['2000::/3'])
const RESERVED_V6 = blockList([
  '2001::/23', // protocol assignments, including Teredo
  '2001:db8::/32', // documentation
  '3fff::/20', // documentation
])

type Reach = 'public' | 'private' | 'forbidden'

/** The eight 16-bit groups of an IPv6 address. */
function groupsOf(address: string) {
  // The URL parser writes every IPv6 address the same way, with any dotted IPv4 tail as hex.
  const canonical = new URL(`http://[${address}]`).hostname.slice(1, -1)
  const [head, tail] = canonical.split('::')
  const parse = (part: string | undefined) => (part ? part.split(':').map((group) => parseInt(group, 16)) : [])
  const start = parse(head)
  if (tail === undefined) return start
  const end = parse(tail)
  return [...start, ...Array<number>(8 - start.length - end.length).fill(0), ...end]
}

/** Says how an address may be used. Anything it does not understand is forbidden. */
export function classifyAddress(address: string): Reach {
  // A link-local address can carry the interface it belongs to: fe80::1%eth0.
  const plain = address.split('%')[0]
  const version = isIP(plain)
  if (version === 4) {
    if (FORBIDDEN_V4.check(plain)) return 'forbidden'
    return PRIVATE_V4.check(plain) ? 'private' : 'public'
  }
  if (version !== 6) return 'forbidden'

  const groups = groupsOf(plain)
  const v4 = (high: number, low: number) => [high >> 8, high & 255, low >> 8, low & 255].join('.')
  const startsWith = (...prefix: number[]) => prefix.every((group, index) => groups[index] === group)
  if (FORBIDDEN_V6.check(plain, 'ipv6')) return 'forbidden'
  if (startsWith(0, 0, 0, 0, 0, 0, 0, 1)) return 'private'
  // IPv6 addresses that stand for an IPv4 one are judged by that one: mapped (::ffff:a.b.c.d),
  // the old compatible form (::a.b.c.d), NAT64 (64:ff9b::a.b.c.d) and 6to4 (2002:a.b.c.d::).
  if (startsWith(0, 0, 0, 0, 0, 0xffff) || startsWith(0, 0, 0, 0, 0, 0) || startsWith(0x64, 0xff9b, 0, 0, 0, 0)) {
    return classifyAddress(v4(groups[6], groups[7]))
  }
  if (startsWith(0x2002)) return classifyAddress(v4(groups[1], groups[2]))
  return GLOBAL_V6.check(plain, 'ipv6') && !RESERVED_V6.check(plain, 'ipv6') ? 'public' : 'private'
}

function requireAllowed(address: string, { allowPrivateNetwork }: OutboundTarget) {
  const reach = classifyAddress(address)
  if (reach === 'forbidden') throw new OutboundError('That address is not allowed.')
  if (reach === 'private' && !allowPrivateNetwork) {
    throw new OutboundError('That is a private network address, which is not allowed for this service.')
  }
}

// ---------------------------------------------------------------------------
// Requests

function requireAllowedUrl(url: URL, target: OutboundTarget) {
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && target.allowPrivateNetwork)) {
    throw new OutboundError('The address must use https.')
  }
  if (url.username || url.password) throw new OutboundError('The address must not contain a user name or password.')
  if (!target.origins.includes(url.origin)) throw new OutboundError('The server pointed to a different address.')
}

/** Sends one request, without following redirects. */
async function send(
  url: URL,
  target: OutboundTarget,
  request: OutboundRequest,
  signal: AbortSignal,
  resolve: Resolver,
): Promise<OutboundResponse> {
  requireAllowedUrl(url, target)
  const hostname = url.hostname.replace(/^\[|\]$/g, '')
  let addresses: Address[]
  if (isIP(hostname)) {
    // Node skips `lookup` for a plain address, so it has to be checked here.
    addresses = [{ address: hostname, family: isIP(hostname) }]
  } else {
    addresses = await Promise.race([
      resolve(hostname),
      new Promise<never>((_, reject) => signal.addEventListener('abort', () => reject(signal.reason), { once: true })),
    ])
  }
  if (addresses.length === 0) throw new OutboundError('Could not find that server.')
  // Every result, not just the first: Node may try any of them.
  for (const { address } of addresses) requireAllowed(address, target)

  const maxBytes = request.maxBytes ?? MAX_RESPONSE_BYTES
  return new Promise((done, fail) => {
    const outgoing = (url.protocol === 'https:' ? httpsRequest : httpRequest)(
      url,
      {
        method: request.method ?? 'GET',
        headers: {
          'User-Agent': 'Sprout',
          ...request.headers,
          ...(request.body === undefined ? {} : { 'Content-Length': String(Buffer.byteLength(request.body)) }),
        },
        // A shared connection could have been opened under another integration's rules.
        agent: false,
        signal,
        // Connect to what was just checked instead of asking DNS again.
        lookup: (_hostname, options, callback) => {
          if (options.all) callback(null, addresses)
          else callback(null, addresses[0].address, addresses[0].family)
        },
      },
      (response) => {
        const chunks: Buffer[] = []
        let size = 0
        let kept = 0
        response.on('data', (chunk: Buffer) => {
          size += chunk.length
          if (size > maxBytes) {
            response.destroy(new OutboundError('The server sent too much data.', true))
            return
          }
          chunks.push(chunk)
          if (request.keepEnd === undefined) return
          kept += chunk.length
          while (kept - chunks[0].length >= request.keepEnd) kept -= chunks.shift()!.length
        })
        response.on('end', () => done({ status: response.statusCode ?? 0, headers: response.headers, body: Buffer.concat(chunks) }))
        response.on('error', fail)
      },
    )
    outgoing.on('error', fail)
    outgoing.end(request.body)
  })
}

/**
 * Calls an outside service. Redirects are followed for GET only, within the same origin unless
 * `followElsewhere` is set, at most three times. Throws `OutboundError` if there is no answer; any status is an answer.
 */
export async function outboundRequest(
  address: string | URL,
  target: OutboundTarget,
  request: OutboundRequest = {},
  resolve: Resolver = systemResolver,
): Promise<OutboundResponse> {
  const signal = AbortSignal.timeout(request.timeoutMs ?? TIMEOUT_MS)
  let url = new URL(address)
  try {
    for (let redirects = 0; ; redirects++) {
      const response = await send(url, target, request, signal, resolve)
      const location = response.headers.location
      const isRedirect = [301, 302, 303, 307, 308].includes(response.status) && location !== undefined
      if (!isRedirect || (request.method ?? 'GET') !== 'GET') return response
      if (redirects === MAX_REDIRECTS) throw new OutboundError('The server redirected too many times.')
      const next = URL.parse(location, url)
      if (!next || (next.origin !== url.origin && !request.followElsewhere)) throw new OutboundError('The server pointed to a different address.')
      if (next.origin !== url.origin) {
        target = { ...target, origins: [next.origin] }
        request = { ...request, headers: {} }
      }
      url = next
    }
  } catch (error) {
    if (error instanceof OutboundError) throw error
    if (signal.aborted) throw new OutboundError('The server took too long to answer.', true)
    // The code says what went wrong (ECONNREFUSED, a certificate problem) without quoting the server.
    const code = error instanceof Error && 'code' in error ? String(error.code) : ''
    if (code === 'ENOTFOUND' || code === 'EAI_AGAIN') throw new OutboundError('Could not find that server.')
    if (/CERT|SELF_SIGNED|UNABLE_TO_VERIFY/.test(code)) {
      throw new OutboundError('Could not make a secure connection: its certificate is not trusted.')
    }
    throw new OutboundError('Could not reach the server.', code !== 'ECONNREFUSED')
  }
}
