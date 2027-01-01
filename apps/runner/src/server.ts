/**
 * The runner over HTTP, for the API and nobody else: `POST /<call>` with the arguments as a JSON
 * array, and the shared secret as a bearer token. It belongs on a private network.
 *
 * Nothing about a request is logged, because it can hold a sign-in code.
 */
import { createHash, timingSafeEqual } from 'node:crypto'
import { type IncomingMessage, createServer } from 'node:http'
import { RunnerError, type RunnerErrorCode } from './error.ts'
import type { Cursor, RunId, Runner, RunnerEvent } from './runner.ts'

/** What the API needs. Each call checks its own arguments. */
const calls = [
  ...(['check', 'prepare', 'agents', 'startSignIn', 'signIn', 'enterCode', 'cancelSignIn', 'account', 'removeAccount'] as const),
  ...(['startStage', 'status', 'events', 'stop', 'remove', 'list'] as const),
  ...(['requests', 'publish', 'published', 'answer'] as const),
] satisfies (keyof Runner)[]

/**
 * The oldest request only, because the API handles one at a time. Repository code can send many, and
 * all of them together could be too much for one answer.
 */
const readRequests = async (runner: Runner, run: RunId) => (await runner.requests(run)).slice(0, 1)

/** The most events in one answer. The API asks again for the rest. */
export const maxEvents = 200

/** What there is now after the cursor, because an answer has to end. */
async function readEvents(runner: Runner, run: RunId, after: Cursor) {
  const events: RunnerEvent[] = []
  for await (const event of runner.events(run, after, { follow: false })) {
    events.push(event)
    if (events.length === maxEvents) break
  }
  return events
}

const statuses: Record<RunnerErrorCode, number> = { invalid: 400, not_found: 404, conflict: 409, stopped: 409, not_ready: 503, expires_soon: 409, timed_out: 409 }

const maxBodyBytes = 50_000
/** Holds the whole prompt, each character of which can take several bytes, or what is allowed for a tall stack. */
const maxLargeBytes = 1_500_000
const large: string[] = ['startStage', 'publish', 'answer']
const minSecretLength = 32

const hash = (text: string) => createHash('sha256').update(text).digest()

/** Throws without saying what was sent: the message of `JSON.parse` would repeat a part of it. */
async function readArguments(request: IncomingMessage, maxBytes: number): Promise<unknown[]> {
  const chunks: Buffer[] = []
  let size = 0
  for await (const chunk of request as AsyncIterable<Buffer>) {
    size += chunk.length
    if (size > maxBytes) throw new RunnerError('invalid', 'The request is too large.')
    chunks.push(chunk)
  }
  let body: unknown
  try {
    body = JSON.parse(Buffer.concat(chunks).toString())
  } catch {
    // Refused below.
  }
  if (!Array.isArray(body)) throw new RunnerError('invalid', 'The body must be a JSON array.')
  return body
}

export function createRunnerServer(runner: Runner, secret: string) {
  if (secret.length < minSecretLength) throw new Error(`The runner's secret must have at least ${minSecretLength} characters.`)
  const expected = hash(`Bearer ${secret}`)

  return createServer(async (request, response) => {
    const send = (status: number, body: object) =>
      response.writeHead(status, { 'Content-Type': 'application/json' }).end(JSON.stringify(body))
    const refuse = (status: number, code: string, message: string) => {
      // The rest of a body that was not read must not be taken for the next request.
      if (!request.complete) response.setHeader('Connection', 'close')
      send(status, { error: { code, message } })
    }
    if (!timingSafeEqual(hash(request.headers.authorization ?? ''), expected)) return refuse(401, 'unauthorized', 'Wrong secret.')
    const name = calls.find((call) => request.url === `/${call}`)
    if (request.method !== 'POST' || !name) return refuse(404, 'no_such_call', 'No such call.')
    try {
      const values = await readArguments(request, large.includes(name) ? maxLargeBytes : maxBodyBytes)
      const call = runner[name] as (...values: unknown[]) => Promise<unknown>
      const read = { events: () => readEvents(runner, values[0] as RunId, values[1] as Cursor), requests: () => readRequests(runner, values[0] as RunId) }
      const result = await (name === 'events' || name === 'requests' ? read[name]() : call.apply(runner, values))
      send(200, { result: result ?? null })
    } catch (error) {
      if (error instanceof RunnerError) return refuse(statuses[error.code], error.code, error.message)
      console.error(`${name} failed:`, error instanceof Error ? error.message : 'unknown error')
      refuse(500, 'failed', 'The runner had a problem.')
    }
  })
}
