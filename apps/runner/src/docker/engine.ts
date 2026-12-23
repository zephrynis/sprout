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

export interface LogLine {
  at: string
  stream: 'stdout' | 'stderr'
  text: string
}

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
        path: `/v${apiVersion}${path}`,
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
  async *logs(id: string, { follow = false, signal }: { follow?: boolean; signal?: AbortSignal } = {}): AsyncGenerator<LogLine> {
    let response: IncomingMessage | undefined
    try {
      response = await this.#open('GET', `/containers/${id}/logs?stdout=1&stderr=1&timestamps=1&follow=${follow}`, undefined, signal)
      if (response.statusCode !== 200) throw new EngineError(response.statusCode ?? 0, `Docker: ${await readAll(response)}`)
      yield* readLines(response)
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
export async function* readLines(source: AsyncIterable<Buffer>): AsyncGenerator<LogLine> {
  const open: Record<LogLine['stream'], { at: string; parts: Buffer[] }> = {
    stdout: { at: '', parts: [] },
    stderr: { at: '', parts: [] },
  }
  let rest = Buffer.alloc(0)
  for await (const chunk of source) {
    rest = Buffer.concat([rest, chunk])
    while (rest.length >= 8) {
      const end = 8 + rest.readUInt32BE(4)
      if (rest.length < end) break
      const stream = rest[0] === 2 ? 'stderr' : 'stdout'
      const entry = rest.subarray(8, end)
      rest = rest.subarray(end)

      const space = entry.indexOf(' ')
      const text = entry.subarray(space + 1)
      const line = open[stream]
      if (line.parts.length === 0) line.at = new Date(entry.toString('latin1', 0, space)).toISOString()
      const complete = text.at(-1) === 0x0a
      line.parts.push(complete ? text.subarray(0, -1) : text)
      if (!complete) continue
      yield { at: line.at, stream, text: Buffer.concat(line.parts).toString() }
      line.parts = []
    }
  }
  for (const stream of ['stdout', 'stderr'] as const) {
    const { at, parts } = open[stream]
    if (parts.length > 0) yield { at, stream, text: Buffer.concat(parts).toString() }
  }
}
