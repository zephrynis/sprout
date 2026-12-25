/**
 * The few calls of the Kubernetes API that the runner needs, all in one namespace. Like
 * `../docker/engine.ts` it speaks to the API itself, because whoever holds this access holds every
 * sign-in: the less code beside it, the better.
 */
import { randomBytes } from 'node:crypto'
import type { IncomingMessage } from 'node:http'
import { Agent, type RequestOptions, request } from 'node:https'
import type { Duplex } from 'node:stream'
import { setTimeout as sleep } from 'node:timers/promises'
import type { Labels } from '../docker/engine.ts'

export interface ClusterAccess {
  /** Such as `https://10.96.0.1:443`. */
  url: string
  /** The certificate authority of that address, as PEM. */
  ca: string
  /** Asked for each call, because the cluster replaces it now and then. */
  token(): Promise<string>
  namespace: string
}

export class ClusterError extends Error {
  readonly status: number

  constructor(status: number, message: string) {
    super(message)
    this.name = 'ClusterError'
    this.status = status
  }
}

export const hasStatus = (error: unknown, ...statuses: number[]) => error instanceof ClusterError && statuses.includes(error.status)

interface Meta {
  name: string
  uid: string
  resourceVersion: string
  creationTimestamp: string
  deletionTimestamp?: string
  labels?: Labels
}

export interface Resource {
  metadata: Meta
}

export interface ContainerState {
  waiting?: { reason?: string; message?: string }
  running?: { startedAt: string }
  terminated?: { exitCode: number; reason?: string; startedAt: string | null; finishedAt: string | null }
}

export interface Pod extends Resource {
  /** Without a node it has not been given to one yet, so nothing of it runs. */
  spec: { nodeName?: string }
  status: {
    phase?: 'Pending' | 'Running' | 'Succeeded' | 'Failed' | 'Unknown'
    reason?: string
    message?: string
    podIP?: string
    startTime?: string
    conditions?: { type: string; status: string; message?: string }[]
    initContainerStatuses?: { state?: ContainerState }[]
    /** Every pod of the runner has one container, besides the one that comes before it. */
    containerStatuses?: { state?: ContainerState }[]
  }
}

export interface ConfigMap extends Resource {
  data?: Record<string, string>
}

interface Kinds {
  pods: Pod
  persistentvolumeclaims: Resource
  configmaps: ConfigMap
  secrets: Resource
  networkpolicies: Resource
}

const api: Record<keyof Kinds, { path: string; apiVersion: string; kind: string }> = {
  pods: { path: '/api/v1', apiVersion: 'v1', kind: 'Pod' },
  persistentvolumeclaims: { path: '/api/v1', apiVersion: 'v1', kind: 'PersistentVolumeClaim' },
  configmaps: { path: '/api/v1', apiVersion: 'v1', kind: 'ConfigMap' },
  secrets: { path: '/api/v1', apiVersion: 'v1', kind: 'Secret' },
  networkpolicies: { path: '/apis/networking.k8s.io/v1', apiVersion: 'networking.k8s.io/v1', kind: 'NetworkPolicy' },
}

export interface LogLine {
  /** Milliseconds since 1970. */
  at: number
  /** Null if the line was longer than the limit. */
  text: string | null
}

export interface LogOptions {
  /** Go on until the pod has ended, also if the connection does not last that long. */
  follow?: boolean
  signal?: AbortSignal
}

/** The same as for Docker: a request to the gateway can be 5 MB, and grows when it is printed. */
const maxLineBytes = 32_000_000

const callMs = 30_000
/** How long a connection waits for the next read. Less than the cluster's API or anything before it would keep it. */
const idleMs = 20_000
/** Only for calls that stay open. Kubernetes ends a watch by itself after this. */
const watchSeconds = 240

async function readAll(response: IncomingMessage) {
  const chunks: Buffer[] = []
  for await (const chunk of response) chunks.push(chunk as Buffer)
  return Buffer.concat(chunks).toString()
}

const messageOf = (text: string) => {
  try {
    return (JSON.parse(text) as { message?: string }).message ?? text
  } catch {
    return text
  }
}

const withLabels = (labels: Labels) =>
  encodeURIComponent(
    Object.entries(labels)
      .map(([name, value]) => `${name}=${value}`)
      .join(','),
  )

export const isOver = ({ status }: Pod) =>
  (status.phase === 'Succeeded' || status.phase === 'Failed') && !status.containerStatuses?.some(({ state }) => state?.running)

export class Cluster {
  readonly #access: ClusterAccess
  /**
   * Only for reads, of which there are several each second while a run goes on: a new connection takes longer
   * than the read itself. A kept one can break just as it is used again, and then nobody knows whether a
   * change was made. So changes, and what stays open, get a connection of their own.
   */
  readonly #reads = new Agent({ keepAlive: true, maxFreeSockets: 8, timeout: idleMs })

  constructor(access: ClusterAccess) {
    this.#access = access
  }

  /** Lets go of connections that wait for another read. */
  close() {
    this.#reads.destroy()
  }

  async #options(method: string, path: string, headers: Record<string, string | number> = {}): Promise<RequestOptions> {
    const { url, ca, token } = this.#access
    const { hostname, port } = new URL(url)
    return {
      // Written with brackets in an address, but not here.
      host: hostname.replace(/^\[|\]$/g, ''),
      port: port || 443,
      method,
      path,
      ca,
      agent: false,
      headers: { Authorization: `Bearer ${await token()}`, ...headers },
    }
  }

  #path(kind: keyof Kinds, name = '') {
    return `${api[kind].path}/namespaces/${this.#access.namespace}/${kind}${name && `/${name}`}`
  }

  async #open(
    method: string,
    path: string,
    { body, type = 'application/json', signal, agent = false }: { body?: object; type?: string; signal?: AbortSignal; agent?: Agent | false } = {},
  ): Promise<IncomingMessage> {
    const text = body && JSON.stringify(body)
    const options = await this.#options(method, path, text ? { 'Content-Type': type, 'Content-Length': Buffer.byteLength(text) } : {})
    let isKept = false
    let response: IncomingMessage
    try {
      response = await new Promise<IncomingMessage>((resolve, reject) => {
        const call = request({ ...options, agent, signal })
        call.on('response', resolve)
        call.on('error', (error) => {
          isKept = call.reusedSocket
          reject(error)
        })
        call.end(text)
      })
    } catch (error) {
      // The other side had closed it in the meantime. Only reads use one again, so asking anew does no harm.
      if (isKept && !signal?.aborted) return this.#open(method, path, { body, type, signal })
      throw error
    }
    const status = response.statusCode ?? 0
    if (status >= 300) throw new ClusterError(status, `Kubernetes: ${messageOf(await readAll(response))}`)
    return response
  }

  async #call<T>(method: string, path: string, options: { body?: object; type?: string } = {}): Promise<T> {
    const agent = method === 'GET' && this.#reads
    return JSON.parse(await readAll(await this.#open(method, path, { ...options, agent, signal: AbortSignal.timeout(callMs) }))) as T
  }

  create<K extends keyof Kinds>(kind: K, name: string, labels: Labels, body: object, metadata: object = {}): Promise<Kinds[K]> {
    const { apiVersion, kind: type } = api[kind]
    return this.#call('POST', this.#path(kind), { body: { apiVersion, kind: type, metadata: { ...metadata, name, labels }, ...body } })
  }

  async find<K extends keyof Kinds>(kind: K, name: string): Promise<Kinds[K] | null> {
    try {
      return await this.#call<Kinds[K]>('GET', this.#path(kind, name))
    } catch (error) {
      if (hasStatus(error, 404)) return null
      throw error
    }
  }

  async list<K extends keyof Kinds>(kind: K, labels: Labels): Promise<Kinds[K][]> {
    return (await this.#call<{ items: Kinds[K][] }>('GET', `${this.#path(kind)}?labelSelector=${withLabels(labels)}`)).items
  }

  /**
   * Does nothing if it is gone already. What it was in use for may still be ending: see `gone`.
   * With `asSeen` it fails with 409 if the thing has changed since.
   */
  async delete(kind: keyof Kinds, name: string, asSeen?: Resource) {
    const { uid, resourceVersion } = asSeen?.metadata ?? {}
    try {
      await this.#call('DELETE', this.#path(kind, name), asSeen && { body: { preconditions: { uid, resourceVersion } } })
    } catch (error) {
      if (!hasStatus(error, 404)) throw error
    }
  }

  async gone(kind: 'pods' | 'persistentvolumeclaims', name: string) {
    await this.until(kind, name, (found) => found === null, AbortSignal.timeout(60_000))
  }

  /**
   * Ends a pod but keeps it, and with it what it printed. Deleting would lose that. The cluster
   * does this for any pod that has been active for longer than its deadline.
   */
  async endPod(name: string) {
    try {
      const body = { spec: { activeDeadlineSeconds: 1 } }
      await this.#call('PATCH', this.#path('pods', name), { body, type: 'application/merge-patch+json' })
    } catch (error) {
      if (!hasStatus(error, 404)) throw error
    }
  }

  /** Waits until this holds. Gets null once there is no such thing. */
  async until<K extends 'pods' | 'persistentvolumeclaims'>(
    kind: K,
    name: string,
    holds: (found: Kinds[K] | null) => boolean,
    signal: AbortSignal,
  ): Promise<Kinds[K] | null> {
    while (true) {
      signal.throwIfAborted()
      const found = await this.find(kind, name)
      if (holds(found)) return found
      if (found) {
        const from = `fieldSelector=metadata.name%3D${name}&resourceVersion=${found.metadata.resourceVersion}`
        const response = await this.#open('GET', `${this.#path(kind)}?watch=1&timeoutSeconds=${watchSeconds}&${from}`, { signal })
        try {
          for await (const { text } of readLines(response, (line) => ({ at: 0, line }))) {
            const { type, object } = JSON.parse(text ?? '{}') as { type?: string; object: Kinds[K] }
            // An error says that this has to start again.
            if (type !== 'ADDED' && type !== 'MODIFIED' && type !== 'DELETED') break
            const now = type === 'DELETED' ? null : object
            if (holds(now)) return now
          }
        } catch (error) {
          // A connection that broke is made again.
          if (signal.aborted) throw error
        } finally {
          response.destroy()
        }
      }
      await sleep(200, null, { signal })
    }
  }

  /** What a pod printed, in pieces as they arrive, each line with its time before it. */
  async *#output(name: string, { follow = false, since, signal }: LogOptions & { since?: number }): AsyncGenerator<Buffer> {
    const from = since === undefined ? '' : `&sinceTime=${encodeURIComponent(new Date(since).toISOString())}`
    let response: IncomingMessage | undefined
    try {
      response = await this.#open('GET', `${this.#path('pods', name)}/log?container=main&timestamps=true&follow=${follow}${from}`, { signal })
      for await (const chunk of response) yield chunk as Buffer
    } catch (error) {
      // 400 means that the container never started, so it printed nothing. A connection that broke
      // while following is made again by the caller.
      const isOver = signal?.aborted || hasStatus(error, 400, 404) || (follow && !(error instanceof ClusterError))
      if (!isOver) throw error
    } finally {
      response?.destroy()
    }
  }

  #source(name: string, signal?: AbortSignal): LogSource {
    return {
      isEnded: async () => {
        const pod = await this.find('pods', name)
        return !pod || isOver(pod)
      },
      output: (follow, since) => this.#output(name, { follow, since, signal }),
    }
  }

  /**
   * Everything a pod printed, line by line. Kubernetes does not say which lines were errors.
   *
   * It keeps a limited amount for each container, 10 MB unless a node is set up otherwise. What
   * came before that can no longer be read, except by someone who was following.
   */
  logs(name: string, { follow = false, signal }: LogOptions = {}): AsyncGenerator<LogLine> {
    return readLogs(this.#source(name, signal), { follow, signal })
  }

  /** See the function of the same name. */
  printsTooMuch(name: string, max: { bytes: number; lineBytes: number }, signal: AbortSignal, onOutput?: () => void) {
    return printsTooMuch(this.#source(name, signal), max, signal, onOutput)
  }

  /** Writes to the pod's standard input. Returns once the cluster has taken it. */
  async write(name: string, text: string) {
    const path = `${this.#path('pods', name)}/attach?container=main&stdin=true&stdout=false&stderr=false`
    const headers = {
      Connection: 'Upgrade',
      Upgrade: 'websocket',
      'Sec-WebSocket-Version': 13,
      'Sec-WebSocket-Key': randomBytes(16).toString('base64'),
      'Sec-WebSocket-Protocol': 'v4.channel.k8s.io',
    }
    const options = await this.#options('GET', path, headers)
    const { socket, first } = await new Promise<{ socket: Duplex; first: Buffer }>((resolve, reject) => {
      const call = request({ ...options, signal: AbortSignal.timeout(callMs) })
      call.on('upgrade', (_response, socket, first) => resolve({ socket, first }))
      call.on('response', async (response) => {
        const message = await readAll(response).catch(() => '')
        reject(new ClusterError(response.statusCode ?? 0, `Kubernetes: ${messageOf(message)}`))
      })
      call.on('error', reject).end()
    })
    // The first byte says which stream it is for, and 0 is standard input.
    socket.write(frame(2, Buffer.concat([Buffer.of(0), Buffer.from(text)])))
    // Taken in order, so what was written has arrived once this is answered.
    socket.write(frame(8, closedWell))
    await untilClosed(socket, first)
  }
}

/** The code for an ordinary end, 1000. */
const closedWell = Buffer.from([0x03, 0xe8])

/**
 * Resolves only if the other side says that the connection ended as it should. A connection that
 * just breaks says nothing about whether anything arrived, so that is an error like any other.
 */
export async function untilClosed(socket: Duplex, first: Buffer, timeoutMs = callMs) {
  let rest = first
  /** What the cluster says on the stream for errors, number 3. */
  let failure: string | null = null
  try {
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('Kubernetes did not take what was written.')), timeoutMs)
      const read = () => {
        for (let message = readFrame(rest); message; message = readFrame(rest)) {
          rest = message.rest
          const { kind, data } = message
          if (kind === 8) {
            clearTimeout(timer)
            const code = data.length >= 2 ? data.readUInt16BE(0) : null
            if (failure !== null) reject(new Error(`Kubernetes could not write to the container: ${failure}`))
            else if (code !== 1000) reject(new Error(`Kubernetes ended the connection with code ${code}.`))
            else resolve()
            return
          }
          const text = data.toString('utf8', 1)
          if (data[0] === 3 && text && !text.includes('"status":"Success"')) failure = messageOf(text)
        }
      }
      const broke = (error?: Error) => {
        clearTimeout(timer)
        reject(new Error(`The connection to Kubernetes broke before it took what was written${error ? `: ${error.message}` : '.'}`))
      }
      socket.on('data', (chunk: Buffer) => {
        rest = Buffer.concat([rest, chunk])
        read()
      })
      // Whichever comes first counts, so an end after the last message changes nothing.
      socket.on('error', broke).on('end', () => broke()).on('close', () => broke())
      read()
    })
  } finally {
    socket.on('error', () => {})
    socket.destroy()
  }
}

/** The first whole WebSocket message in there, which servers send without a mask, and what follows it. */
function readFrame(from: Buffer) {
  if (from.length < 2) return null
  const short = from[1] & 0x7f
  const head = short === 126 ? 4 : short === 127 ? 10 : 2
  if (from.length < head) return null
  const size = short === 126 ? from.readUInt16BE(2) : short === 127 ? Number(from.readBigUInt64BE(2)) : short
  if (from.length < head + size) return null
  return { kind: from[0] & 0x0f, data: from.subarray(head, head + size), rest: from.subarray(head + size) }
}

/** One WebSocket message. Those of a client have to be masked. */
function frame(kind: number, data: Buffer) {
  const head = data.length < 126 ? Buffer.alloc(2) : data.length < 65_536 ? Buffer.alloc(4) : Buffer.alloc(10)
  head[0] = 0x80 | kind
  if (head.length === 2) head[1] = data.length
  if (head.length === 4) {
    head[1] = 126
    head.writeUInt16BE(data.length, 2)
  }
  if (head.length === 10) {
    head[1] = 127
    head.writeBigUInt64BE(BigInt(data.length), 2)
  }
  head[1] |= 0x80
  const mask = randomBytes(4)
  return Buffer.concat([head, mask, data.map((byte, i) => byte ^ mask[i % 4])])
}

/** Where the output of one pod is read from, as often as needed. */
export interface LogSource {
  isEnded(): Promise<boolean>
  /** From this time on, in whole seconds, so some of what was read before comes again. */
  output(follow: boolean, since: number | undefined): AsyncIterable<Buffer>
}

/**
 * Tells what is new from what comes again on another connection. Several lines can have the very
 * same time, so it also counts those.
 */
class Place {
  #key = ''
  #count = 0
  /** How many lines with that time are still to come again. Null once something new was seen. */
  #again: number | null = 0
  since: number | undefined

  /** To be called for each new connection. */
  begin() {
    this.#again = this.#count
  }

  /** Whether the line that starts with this time is new. Asked once for each, in order. */
  isNew(key: string) {
    if (this.#again === null || key > this.#key) return true
    return key === this.#key && this.#again-- <= 0
  }

  /** A new line that was read to its end. */
  took({ key, at }: { key: string; at: number }) {
    this.#count = key === this.#key ? this.#count + 1 : 1
    this.#key = key
    this.#again = null
    this.since = at
  }
}

export async function* readLogs(source: LogSource, { follow = false, signal }: LogOptions = {}): AsyncGenerator<LogLine> {
  const place = new Place()
  while (!signal?.aborted) {
    // Before reading, or something could be printed in between and be missed.
    const ended = !follow || (await source.isEnded())
    place.begin()
    // What has no end yet is read again, unless there is no more to come.
    for await (const { at, text, key } of readLines(source.output(!ended, place.since), readTime, { keepRest: ended })) {
      if (!place.isNew(key)) continue
      place.took({ key, at })
      yield { at, text }
    }
    if (ended) return
    await sleep(200, null, { signal }).catch(() => {})
  }
}

/** Longer than any time that Kubernetes puts before a line. */
const maxTimeBytes = 64

/**
 * Whether a pod prints more than allowed, in all or in one line, not counting the times that the
 * cluster adds. Says so without waiting for the end of a line, and keeps nothing. False once the
 * pod has ended. `onOutput` is called only for what was not there before.
 */
export async function printsTooMuch(
  source: LogSource,
  max: { bytes: number; lineBytes: number },
  signal: AbortSignal,
  onOutput: () => void = () => {},
) {
  const place = new Place()
  /** Of all lines that ended. */
  let size = 0
  /** How much of a line without an end was there on an earlier connection. */
  let before = 0
  while (!signal.aborted) {
    const ended = await source.isEnded()
    place.begin()
    let head = Buffer.alloc(0)
    /** Of the current line, once its time was read. Null if the line does not count. */
    let time: { key: string; at: number } | null | undefined
    let line = 0
    for await (const chunk of source.output(!ended, place.since)) {
      for (let at = 0; at < chunk.length; ) {
        const newline = chunk.indexOf(0x0a, at)
        const end = newline < 0 ? chunk.length : newline
        let data = end - at
        if (time === undefined) {
          const early = head.length
          head = Buffer.concat([head, chunk.subarray(at, Math.min(end, at + maxTimeBytes))])
          const space = head.indexOf(0x20)
          if (space >= 0) {
            const found = readTime(head.toString('latin1', 0, space + 1))
            time = found && place.isNew(found.key) ? found : null
            data -= space + 1 - early
          } else if (newline >= 0 || head.length >= maxTimeBytes) time = null
        }
        if (time) {
          line += data
          if (line > before || newline >= 0) onOutput()
          if (size + line > max.bytes || line > max.lineBytes) return true
        }
        if (newline < 0) break
        if (time) {
          place.took(time)
          size += line + 1
          before = 0
        }
        if (size > max.bytes) return true
        head = Buffer.alloc(0)
        time = undefined
        line = 0
        at = newline + 1
      }
    }
    if (ended) return false
    before = Math.max(before, line)
    await sleep(200, null, { signal }).catch(() => {})
  }
  return false
}

/** Splits off the time of a line. Null for what the cluster itself puts there, such as an error. */
export function readTime(line: string) {
  const [, seconds, fraction = '', zone] = /^(\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d)(?:\.(\d{1,9}))?(Z|[+-]\d\d:\d\d) /.exec(line) ?? []
  if (!seconds) return null
  const start = Date.parse(`${seconds}${zone}`)
  const nanos = fraction.padEnd(9, '0')
  return {
    at: start + Number(nanos.slice(0, 3)),
    /** Finer than `at`, and sorts as text. */
    key: `${String(start).padStart(15, '0')}${nanos}`,
    line: line.slice(line.indexOf(' ') + 1),
  }
}

/** Of a line that is too long it keeps only the start, which has the time, however long it goes on. */
export async function* readLines<T extends { line: string }>(
  source: AsyncIterable<Buffer>,
  read: (line: string) => T | null,
  { maxBytes = maxLineBytes, keepRest = true }: { maxBytes?: number; /** Whether the last line counts without an end. */ keepRest?: boolean } = {},
): AsyncGenerator<Omit<T, 'line'> & { text: string | null }> {
  let parts: Buffer[] = []
  let size = 0
  const take = () => {
    const found = read(Buffer.concat(parts).toString())
    const isWhole = size <= maxBytes
    parts = []
    size = 0
    if (!found) return null
    const { line, ...rest } = found
    return { ...rest, text: isWhole ? line : null }
  }
  const add = (part: Buffer) => {
    if (size <= maxBytes && size + part.length > maxBytes) parts = [Buffer.concat([...parts, part]).subarray(0, 100)]
    else if (size <= maxBytes) parts.push(part)
    size += part.length
  }
  for await (const chunk of source) {
    let at = 0
    for (let end = chunk.indexOf(0x0a); end >= 0; end = chunk.indexOf(0x0a, at)) {
      add(chunk.subarray(at, end))
      const line = take()
      if (line) yield line
      at = end + 1
    }
    if (at < chunk.length) add(chunk.subarray(at))
  }
  if (size > 0 && keepRest) {
    const line = take()
    if (line) yield line
  }
}
