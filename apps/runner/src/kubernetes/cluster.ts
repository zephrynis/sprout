/**
 * The few calls of the Kubernetes API that the runner needs, all in one namespace. Like
 * `../docker/engine.ts` it speaks to the API itself, because whoever holds this access holds every
 * sign-in: the less code beside it, the better.
 */
import { randomBytes } from 'node:crypto'
import type { IncomingMessage } from 'node:http'
import { type RequestOptions, request } from 'node:https'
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

  constructor(access: ClusterAccess) {
    this.#access = access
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

  async #open(method: string, path: string, { body, type = 'application/json', signal }: { body?: object; type?: string; signal?: AbortSignal } = {}) {
    const text = body && JSON.stringify(body)
    const options = await this.#options(method, path, text ? { 'Content-Type': type, 'Content-Length': Buffer.byteLength(text) } : {})
    const response = await new Promise<IncomingMessage>((resolve, reject) => {
      request({ ...options, signal }).on('response', resolve).on('error', reject).end(text)
    })
    const status = response.statusCode ?? 0
    if (status >= 300) throw new ClusterError(status, `Kubernetes: ${messageOf(await readAll(response))}`)
    return response
  }

  async #call<T>(method: string, path: string, options: { body?: object; type?: string } = {}): Promise<T> {
    return JSON.parse(await readAll(await this.#open(method, path, { ...options, signal: AbortSignal.timeout(callMs) }))) as T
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

  /** Does nothing if it is gone already. What it was in use for may still be ending: see `gone`. */
  async delete(kind: keyof Kinds, name: string) {
    try {
      await this.#call('DELETE', this.#path(kind, name))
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

  async #isEnded(name: string) {
    const pod = await this.find('pods', name)
    return !pod || isOver(pod)
  }

  /**
   * Everything a pod printed, line by line. Kubernetes does not say which lines were errors.
   *
   * It keeps a limited amount for each container, 10 MB unless a node is set up otherwise. What
   * came before that can no longer be read, except by someone who was following.
   */
  async *logs(name: string, { follow = false, signal }: LogOptions = {}): AsyncGenerator<LogLine> {
    let last = ''
    let since: number | undefined
    while (!signal?.aborted) {
      // Before reading, or something could be printed in between and be missed.
      const ended = !follow || (await this.#isEnded(name))
      for await (const { at, text, key } of readLines(this.#output(name, { follow: !ended, since, signal }), readTime)) {
        if (key <= last) continue
        last = key
        since = at
        yield { at, text }
      }
      if (ended) return
      await sleep(200, null, { signal }).catch(() => {})
    }
  }

  /**
   * Whether a pod prints more than allowed, in all or in one line. Says so without waiting for the
   * end of a line, and keeps nothing. False once the pod has ended.
   */
  async printsTooMuch(name: string, max: { bytes: number; lineBytes: number }, signal: AbortSignal, onOutput: () => void = () => {}) {
    let size = 0
    let line = 0
    let since: number | undefined
    while (!signal.aborted) {
      const ended = await this.#isEnded(name)
      const from = Date.now()
      for await (const chunk of this.#output(name, { follow: !ended, since, signal })) {
        onOutput()
        size += chunk.length
        for (let at = 0; at < chunk.length; ) {
          const end = chunk.indexOf(0x0a, at)
          line += (end < 0 ? chunk.length : end) - at
          if (size > max.bytes || line > max.lineBytes) return true
          if (end < 0) break
          line = 0
          at = end + 1
        }
      }
      if (ended) return false
      // Only what is new, or a connection that breaks now and then would look like output.
      since = from
      await sleep(200, null, { signal }).catch(() => {})
    }
    return false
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
    socket.write(frame(8, Buffer.from([0x03, 0xe8])))
    let answer = first.toString('latin1')
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('Kubernetes did not take what was written.')), callMs)
      const done = () => {
        clearTimeout(timer)
        resolve()
      }
      socket.on('data', (chunk: Buffer) => (answer += chunk.toString('latin1')))
      socket.on('error', done).on('end', done).on('close', done)
    })
    socket.destroy()
    if (answer.includes('"status":"Failure"')) throw new Error('Kubernetes could not write to the container.')
  }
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
  maxBytes = maxLineBytes,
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
  if (size > 0) {
    const line = take()
    if (line) yield line
  }
}
