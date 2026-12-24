/**
 * Where commits wait to be checked. An agent's request to publish is a small text that ends up in the
 * gateway's log, which is no place for the commits themselves. They are sent first, as a file, and the
 * request then names that file.
 *
 * Repository code can send these as well, as many as it likes. Nothing here looks inside.
 */
import { randomUUID } from 'node:crypto'
import { createWriteStream, readdirSync, renameSync, rmSync, statSync } from 'node:fs'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { Transform } from 'node:stream'
import { pipeline } from 'node:stream/promises'

export interface DropBoxOptions {
  /** Nothing else may write here. */
  folder: string
  /** For one file. */
  maxBytes?: number
  /** For all that are there at the same time. */
  maxTotalBytes?: number
  /** For one file to arrive. Only one can at a time, so a slow one keeps out the others. */
  maxMs?: number
}

/** The most files that no request has named yet. The oldest makes room for a new one. */
const maxWaiting = 3

export class DropBox {
  readonly #folder: string
  readonly #maxBytes: number
  readonly #maxTotalBytes: number
  readonly #maxMs: number
  /** The size of each file that arrived whole, by the ID its sender was given. */
  readonly #waiting = new Map<string, number>()
  readonly #taken = new Map<string, number>()
  #arriving = 0
  #isBusy = false

  constructor({ folder, maxBytes = 100_000_000, maxTotalBytes = 500_000_000, maxMs = 5 * 60_000 }: DropBoxOptions) {
    this.#folder = folder
    this.#maxBytes = maxBytes
    this.#maxTotalBytes = maxTotalBytes
    this.#maxMs = maxMs
    // After a restart, nobody knows the IDs of what was waiting. What a request had named still counts.
    for (const name of readdirSync(folder)) {
      if (name.endsWith('.upload')) rmSync(`${folder}/${name}`, { force: true })
      else if (name.endsWith('.bundle')) this.#taken.set(name.slice(0, -'.bundle'.length), statSync(`${folder}/${name}`).size)
    }
  }

  /** Saves the body of a request as a file, and answers with its ID. One at a time. */
  async receive(request: IncomingMessage, response: ServerResponse) {
    const end = (status: number) => void response.writeHead(status, { Connection: 'close' }).end()
    if (this.#isBusy) return end(429)
    if (Number(request.headers['content-length']) > this.#maxBytes) return end(413)
    this.#isBusy = true
    const id = randomUUID()
    const path = this.#uploadPath(id)
    try {
      while (this.#waiting.size >= maxWaiting) this.#discard(this.#waiting.keys().next().value!)
      const measure = new Transform({
        transform: (chunk: Buffer, _encoding, done) => {
          this.#arriving += chunk.length
          const isTooLarge = this.#arriving > this.#maxBytes || this.#total() > this.#maxTotalBytes
          done(isTooLarge ? new Error('Too large') : null, chunk)
        },
      })
      await pipeline(request, measure, createWriteStream(path, { flags: 'wx', mode: 0o644 }), { signal: AbortSignal.timeout(this.#maxMs) })
      this.#waiting.set(id, this.#arriving)
      response.writeHead(201, { 'Content-Type': 'application/json' }).end(JSON.stringify({ id }))
    } catch {
      rmSync(path, { force: true })
      // The connection is gone by now, also where the file was too large.
      response.destroy()
    } finally {
      this.#arriving = 0
      this.#isBusy = false
    }
  }

  /**
   * Ties the file a request names to that request, and returns the request without the name. From then
   * on it is at `<request>.bundle`, cannot be exchanged, and belongs to no other request. Null if it
   * names no file that is there. Requests that are not about publishing come back as they are.
   */
  claim(ask: unknown, request: string): unknown {
    if (typeof ask !== 'object' || ask === null || !('kind' in ask) || ask.kind !== 'publish') return ask
    const { bundle, ...rest } = ask as Record<string, unknown>
    const size = typeof bundle === 'string' ? this.#waiting.get(bundle) : undefined
    if (size === undefined) return null
    renameSync(this.#uploadPath(bundle as string), this.#path(request))
    this.#waiting.delete(bundle as string)
    this.#taken.set(request, size)
    return rest
  }

  /** Once a request has its answer, its file is of no more use. */
  release(request: string) {
    if (!this.#taken.delete(request)) return
    rmSync(this.#path(request), { force: true })
  }

  #discard(id: string) {
    this.#waiting.delete(id)
    rmSync(this.#uploadPath(id), { force: true })
  }

  #total() {
    return [...this.#waiting.values(), ...this.#taken.values()].reduce((sum, size) => sum + size, this.#arriving)
  }

  /** Both are made of IDs that were made here, never of anything that was sent. */
  #uploadPath(id: string) {
    return `${this.#folder}/${id}.upload`
  }

  #path(request: string) {
    return `${this.#folder}/${request}.bundle`
  }
}