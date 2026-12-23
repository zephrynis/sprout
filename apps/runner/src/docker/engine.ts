/**
 * The few calls of Docker's Engine API that the runner needs. It talks to the socket itself,
 * because whoever holds that socket controls the host: the less code beside it, the better.
 */
import { type IncomingMessage, request } from 'node:http'
import type { Duplex } from 'node:stream'

/** Engine 28, the first whose internal networks can be cut off from the host as well. */
const apiVersion = '1.48'

export class EngineError extends Error {
  readonly status: number

  constructor(status: number, message: string) {
    super(message)
    this.name = 'EngineError'
    this.status = status
  }
}

export interface Container {
  Id: string
  State: { Status: string; Running: boolean; OOMKilled: boolean; ExitCode: number; StartedAt: string; FinishedAt: string }
  Config: { Labels: Labels }
  NetworkSettings: { Networks: Record<string, { IPAddress: string }> }
}

export interface Volume {
  Name: string
  Labels: Labels | null
}

export interface Network {
  Name: string
  Driver: string
  Internal: boolean
  EnableIPv6: boolean
  Options: Record<string, string> | null
  Labels: Labels | null
}

/** A piece of a log: a line, or a part of one. */
export interface LogEntry {
  /** As Docker wrote it. */
  at: string
  stream: 'stdout' | 'stderr'
  /** Without the line break. */
  bytes: Buffer
  endsLine: boolean
  /** With what Docker adds to each entry, which for short lines is most of it. */
  size: number
}

export interface LogLine {
  at: string
  stream: 'stdout' | 'stderr'
  /** Null if the line was longer than `maxLineBytes`. */
  text: string | null
}

/**
 * The longest line that is ever held in memory. The gateway takes requests of 5 MB, and those can
 * grow to over four times that when it prints them.
 */
export const maxLineBytes = 32_000_000

/** Docker cuts at 16 KB, so a longer frame means that this is not a log. */
const maxFrameBytes = 1_000_000

export type Labels = Record<string, string>

async function readAll(response: IncomingMessage) {
  const chunks: Buffer[] = []
  for await (const chunk of response) chunks.push(chunk as Buffer)
  return Buffer.concat(chunks).toString()
}

const byLabels = (labels: Labels) =>
  `filters=${encodeURIComponent(JSON.stringify({ label: Object.entries(labels).map(([name, value]) => `${name}=${value}`) }))}`

export class Engine {
  readonly #socketPath: string

  constructor(socketPath: string) {
    this.#socketPath = socketPath
  }

  #open(method: string, path: string, body?: object, signal?: AbortSignal): Promise<IncomingMessage> {
    return new Promise((resolve, reject) => {
      const text = body && JSON.stringify(body)
      const call = request({
        socketPath: this.#socketPath,
        method,
        // An engine that is too old refuses every path with a version, and could not say how old it is.
        path: path === '/version' ? path : `/v${apiVersion}${path}`,
        agent: false,
        signal,
        headers: { Host: 'docker', ...(text && { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(text) }) },
      })
      call.on('response', resolve).on('error', reject).end(text)
    })
  }

  async #call<T>(method: string, path: string, body?: object, signal?: AbortSignal): Promise<T> {
    const response = await this.#open(method, path, body, signal)
    const text = await readAll(response)
    const status = response.statusCode ?? 0
    if (status < 400) return (text ? JSON.parse(text) : undefined) as T
    let message = text
    try {
      message = (JSON.parse(text) as { message: string }).message
    } catch {
      // Not JSON, so the text itself has to do.
    }
    throw new EngineError(status, `Docker: ${message}`)
  }

  version() {
    return this.#call<{ Version: string }>('GET', '/version')
  }

  info() {
    return this.#call<{
      OSType: string
      MemoryLimit: boolean
      CpuCfsQuota: boolean
      PidsLimit: boolean
      SecurityOptions: string[] | null
    }>('GET', '/info')
  }

  image(name: string) {
    return this.#call<{ Id: string }>('GET', `/images/${name}/json`)
  }

  async createContainer(name: string, spec: object) {
    return (await this.#call<{ Id: string }>('POST', `/containers/create?name=${name}`, spec)).Id
  }

  async startContainer(id: string) {
    await this.#call('POST', `/containers/${id}/start`)
  }

  /** Sends the signal, and a kill if the container is still there after some seconds. */
  async stopContainer(id: string, signal: string, seconds: number) {
    await this.#call('POST', `/containers/${id}/stop?signal=${signal}&t=${seconds}`)
  }

  /** Also ends it if it is running. */
  async removeContainer(id: string) {
    await this.#call('DELETE', `/containers/${id}?force=1&v=1`)
  }

  container(id: string) {
    return this.#call<Container>('GET', `/containers/${id}/json`)
  }

  containers(labels: Labels) {
    return this.#call<{ Id: string; State: string; Labels: Labels }[]>('GET', `/containers/json?all=1&${byLabels(labels)}`)
  }

  /** Returns once the container is not running. */
  async wait(id: string, signal?: AbortSignal) {
    await this.#call('POST', `/containers/${id}/wait`, undefined, signal)
  }

  async createNetwork(name: string, options: object) {
    await this.#call('POST', '/networks/create', { Name: name, ...options })
  }

  async removeNetwork(name: string) {
    await this.#call('DELETE', `/networks/${name}`)
  }

  network(name: string) {
    return this.#call<Network>('GET', `/networks/${name}`)
  }

  networks(labels: Labels) {
    return this.#call<{ Name: string; Labels: Labels }[]>('GET', `/networks?${byLabels(labels)}`)
  }

  /** If there is one with this name already, that one stays as it is and is returned. */
  createVolume(name: string, labels: Labels) {
    return this.#call<Volume>('POST', '/volumes/create', { Name: name, Labels: labels })
  }

  volume(name: string) {
    return this.#call<Volume>('GET', `/volumes/${name}`)
  }

  async volumes(labels: Labels) {
    return (await this.#call<{ Volumes: Volume[] | null }>('GET', `/volumes?${byLabels(labels)}`)).Volumes ?? []
  }

  async removeVolume(name: string) {
    await this.#call('DELETE', `/volumes/${name}`)
  }

  /** The container's standard input. */
  attach(id: string): Promise<Duplex> {
    return new Promise((resolve, reject) => {
      const call = request({
        socketPath: this.#socketPath,
        method: 'POST',
        path: `/v${apiVersion}/containers/${id}/attach?stream=1&stdin=1`,
        agent: false,
        headers: { Host: 'docker', Connection: 'Upgrade', Upgrade: 'tcp' },
      })
      call.on('upgrade', (_response, socket) => resolve(socket.on('error', () => {})))
      call.on('response', (response) => {
        response.resume()
        reject(new EngineError(response.statusCode ?? 0, 'Docker: could not attach to the container.'))
      })
      call.on('error', reject).end()
    })
  }

  /** Everything the container printed, line by line. When following, it ends with the container or the signal. */
  logs(id: string, options: { follow?: boolean; signal?: AbortSignal } = {}) {
    return readLines(this.entries(id, options))
  }

  /** The same in the pieces that Docker keeps, each as soon as it is there. */
  async *entries(id: string, { follow = false, signal }: { follow?: boolean; signal?: AbortSignal } = {}): AsyncGenerator<LogEntry> {
    let response: IncomingMessage | undefined
    try {
      response = await this.#open('GET', `/containers/${id}/logs?stdout=1&stderr=1&timestamps=1&follow=${follow}`, undefined, signal)
      if (response.statusCode !== 200) throw new EngineError(response.statusCode ?? 0, `Docker: ${await readAll(response)}`)
      yield* readEntries(response)
    } catch (error) {
      if (!signal?.aborted) throw error
    } finally {
      response?.destroy()
    }
  }
}

/**
 * Docker sends frames: a header of 8 bytes with the stream and the length, then one entry that
 * starts with its time. It cuts lines over 16 KB into several entries, each with a time of its own.
 */
export async function* readEntries(source: AsyncIterable<Buffer>): AsyncGenerator<LogEntry> {
  let rest = Buffer.alloc(0)
  for await (const chunk of source) {
    rest = Buffer.concat([rest, chunk])
    while (rest.length >= 8) {
      const length = rest.readUInt32BE(4)
      if (length > maxFrameBytes) throw new Error('Docker sent a log that cannot be read.')
      const size = 8 + length
      if (rest.length < size) break
      const stream = rest[0] === 2 ? 'stderr' : 'stdout'
      const entry = rest.subarray(8, size)
      rest = rest.subarray(size)

      const space = entry.indexOf(' ')
      const endsLine = entry.at(-1) === 0x0a
      const bytes = entry.subarray(space + 1, endsLine ? -1 : undefined)
      yield { at: entry.toString('latin1', 0, space), stream, bytes, endsLine, size }
    }
  }
}

/** Joins the entries again. Of a line that is too long it keeps nothing, however long it goes on. */
export async function* readLines(entries: AsyncIterable<LogEntry>, maxBytes = maxLineBytes): AsyncGenerator<LogLine> {
  const open = new Map<LogLine['stream'], { at: string; parts: Buffer[]; size: number }>()
  const join = (stream: LogLine['stream'], { at, parts, size }: { at: string; parts: Buffer[]; size: number }): LogLine => ({
    at: new Date(at).toISOString(),
    stream,
    text: size > maxBytes ? null : Buffer.concat(parts).toString(),
  })
  for await (const { at, stream, bytes, endsLine } of entries) {
    const line = open.get(stream) ?? { at, parts: [], size: 0 }
    open.set(stream, line)
    line.size += bytes.length
    if (line.size > maxBytes) line.parts = []
    else line.parts.push(bytes)
    if (!endsLine) continue
    open.delete(stream)
    yield join(stream, line)
  }
  for (const [stream, line] of open) yield join(stream, line)
}

/**
 * Whether there is more output than allowed, in all or in one line. Says so at the entry that is
 * too much, without waiting for the end of a line, and keeps nothing of what it reads.
 */
export async function printsTooMuch(
  entries: AsyncIterable<LogEntry>,
  max: { bytes: number; lineBytes: number },
  onOutput: () => void = () => {},
) {
  let size = 0
  const lines = { stdout: 0, stderr: 0 }
  for await (const entry of entries) {
    onOutput()
    size += entry.size
    lines[entry.stream] += entry.bytes.length
    if (size > max.bytes || lines[entry.stream] > max.lineBytes) return true
    if (entry.endsLine) lines[entry.stream] = 0
  }
  return false
}
