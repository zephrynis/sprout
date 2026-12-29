/**
 * Calls the runner, the separate service that starts containers for agents. See `apps/runner` and
 * docs/agents-design.md. Without its address and secret, agents are not installed here.
 */
import { z } from 'zod'
import { ApiError } from '../http.ts'
import type { AgentName } from './programs.ts'
import type { AllowedPush } from './publishing.ts'

/** Starting something can include the runner's test of the network, which starts containers of its own. */
export const TIMEOUT_MS = 150_000
/** Checking and pushing take up to 11 minutes and what it takes to start two containers. */
const PUBLISH_MS = 15 * 60_000
/** Node gives up on an answer by itself after five minutes. */
const WAIT_MS = 4 * 60_000

export type SignInMethod = 'subscription' | 'console' | 'api_key'

/** One that this version does not know is left out. */
const agentsSchema = z.array(z.object({ name: z.string(), models: z.array(z.string()) }))
export interface InstalledAgent {
  name: AgentName
  models: string[]
}

const output = z.string()
const accountSchema = z.object({ kind: z.string(), expiresAt: z.iso.datetime().nullable() })
const signInSchema = z.discriminatedUnion('state', [
  z.object({ state: z.literal('waiting'), output }),
  z.object({
    state: z.literal('done'),
    output,
    account: accountSchema,
  }),
  z.object({ state: z.enum(['failed', 'cancelled', 'timed_out', 'unknown']), output }),
])

const at = z.iso.datetime()
const message = z.string()
const stageEnd = z.union([
  z.object({ outcome: z.literal('done') }),
  z.object({ outcome: z.literal('stopped') }),
  z.object({ outcome: z.literal('timed_out'), limit: z.enum(['total', 'silence', 'turns']) }),
  z.object({ outcome: z.literal('failed'), reason: z.enum(['error', 'signed_out', 'lost']), message }),
  z.object({ outcome: z.literal('failed'), reason: z.literal('usage_limit'), message, resetsAt: at.nullable() }),
])
const stageStatus = z.discriminatedUnion('state', [
  z.object({ state: z.literal('not_started') }),
  z.object({ state: z.literal('running'), startedAt: at }),
  z.object({ state: z.literal('ended'), startedAt: at, endedAt: at, end: stageEnd }),
])
const position = { cursor: z.int().positive(), at }
const eventSchema = z.discriminatedUnion('kind', [
  z.object({ ...position, kind: z.literal('message'), text: z.string() }),
  z.object({ ...position, kind: z.literal('command'), command: z.string(), exitCode: z.int(), output: z.string() }),
  z.object({ ...position, kind: z.literal('files'), repository: z.string(), files: z.array(z.string()), total: z.int() }),
])
const requestSchema = z.discriminatedUnion('kind', [
  z.object({ id: z.uuid(), kind: z.enum(['open', 'sync']), repository: z.string() }),
  z.object({
    id: z.uuid(),
    kind: z.literal('publish'),
    repository: z.string(),
    branches: z.array(z.object({ name: z.string(), commit: z.string(), title: z.string(), description: z.string() })).min(1),
  }),
  z.object({ id: z.uuid(), kind: z.literal('comment'), body: z.string(), replyTo: z.uuid().optional() }),
  z.object({ id: z.uuid(), kind: z.literal('read_comments'), after: z.uuid().optional() }),
  z.object({ id: z.uuid(), kind: z.literal('set_status'), status: z.enum(['todo', 'in_progress']) }),
])
const publishResult = z.discriminatedUnion('result', [
  z.object({
    result: z.literal('pushed'),
    branches: z.array(z.object({ name: z.string(), before: z.string().nullable(), after: z.string(), rewritten: z.boolean() })),
  }),
  z.object({ result: z.literal('refused'), reason: z.string() }),
  z.object({ result: z.literal('unknown') }),
])
/** Hostile: repository code can send these as well. Only its shape has been checked. */
export type AgentRequest = z.infer<typeof requestSchema>
export type StageEnd = z.infer<typeof stageEnd>
export type StageStatus = z.infer<typeof stageStatus>
/** Hostile, all of it, and it can quote private code. */
export type RunnerEvent = z.infer<typeof eventSchema>

export interface FetchInput {
  repository: string
  url: string
  branches: { name: string; commit: string }[]
  token: string
}

/** Why the runner refused, in its own words. See `apps/runner/src/error.ts`. */
export class RunnerRefusal extends Error {
  readonly code: string

  constructor(code: string, message: string) {
    super(message)
    this.code = code
  }
}

function settings() {
  // Compose passes a variable that is not set as an empty string.
  const { SPROUT_RUNNER_URL: url, SPROUT_RUNNER_SECRET: secret } = process.env
  return url && secret ? { url, secret } : null
}

export const runnerInstalled = () => settings() !== null

const unavailable = () =>
  new ApiError(503, 'agents_unavailable', 'Agents are not working on this installation right now. Ask an administrator to look at the runner.')

/** There was no answer yet. What was asked for may still go on. */
class NoAnswerYet extends ApiError {}

/** For a call that waits for something at the runner, and that joins it when it is made again. */
async function callAndWait<T>(name: string, values: unknown[], schema: z.ZodType<T>): Promise<T> {
  const until = Date.now() + PUBLISH_MS
  while (true) {
    try {
      return await call(name, values, schema, WAIT_MS)
    } catch (error) {
      if (!(error instanceof NoAnswerYet) || Date.now() > until) throw error
    }
  }
}

/** Never logs the arguments, because one of them can be a sign-in code or a token. */
async function call<T>(name: string, values: unknown[], schema: z.ZodType<T>, timeoutMs = TIMEOUT_MS): Promise<T> {
  const runner = settings()
  if (!runner) throw new ApiError(404, 'agents_not_installed', 'Agents are not installed here.')
  let status: number
  let body: unknown
  try {
    const response = await fetch(new URL(name, `${runner.url.replace(/\/+$/, '')}/`), {
      method: 'POST',
      headers: { Authorization: `Bearer ${runner.secret}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(values),
      redirect: 'error',
      signal: AbortSignal.timeout(timeoutMs),
    })
    status = response.status
    body = await response.json()
  } catch (error) {
    const { name: kind, cause } = error as Error & { cause?: { code?: string } }
    console.error(`The runner could not be reached for ${name}:`, cause?.code ?? kind)
    const { status, code, message: text } = unavailable()
    throw kind === 'TimeoutError' ? new NoAnswerYet(status, code, text) : unavailable()
  }
  const refusal = z.object({ error: z.object({ code: z.string(), message: z.string() }) }).safeParse(body).data?.error
  if (refusal && ['invalid', 'not_found', 'conflict', 'stopped', 'expires_soon', 'timed_out', 'no_such_call'].includes(refusal.code)) throw new RunnerRefusal(refusal.code, refusal.message)
  const result = z.object({ result: schema }).safeParse(body)
  if (status !== 200 || !result.success) {
    console.error(`The runner answered ${name} with ${status}:`, refusal?.message ?? 'not what was expected')
    throw unavailable()
  }
  return result.data.result
}

const nothing = z.null()

export const runner = {
  /** Has the runner test its network limits now if that is due, so that nobody has to wait for it later. */
  prepare: () => call('prepare', [], nothing),
  /** Which programs are installed. A runner from before there were several has only Claude Code. */
  agents: async (): Promise<InstalledAgent[]> => {
    try {
      const all = await call('agents', [], agentsSchema, 10_000)
      return all.flatMap(({ name, models }) => (name === 'claude' || name === 'codex' ? [{ name, models }] : []))
    } catch (error) {
      if (error instanceof RunnerRefusal && error.code === 'no_such_call') return [{ name: 'claude', models: [] }]
      throw error
    }
  },
  startSignIn: (account: string, method: SignInMethod, agent: AgentName) => call('startSignIn', [account, method, agent], z.uuid()),
  signIn: (id: string) => call('signIn', [id], signInSchema),
  enterCode: (id: string, code: string) => call('enterCode', [id, code], nothing),
  cancelSignIn: (id: string) => call('cancelSignIn', [id], nothing),
  account: (account: string) => call('account', [account], accountSchema.nullable()),
  removeAccount: (account: string) => call('removeAccount', [account], z.object({ output })),
  startFetch: (run: string, input: FetchInput) => call('startStage', [run, 'fetch', input], nothing),
  /**
   * Without `publish` the agent is not offered to publish, and without `canOpen` not to open repositories. Issue
   * tools require `issue`. With `readOnly` it can only read files, and has none of these.
   */
  startWork: (
    run: string,
    input: { account: string; prompt: string; model?: string; publish?: { prefix: string; committerEmail: string }; canOpen?: boolean; issue?: boolean; readOnly?: true },
  ) => call('startStage', [run, 'work', input], nothing),
  status: (run: string) => call('status', [run], z.object({ fetch: stageStatus, work: stageStatus })),
  /** What there is after the cursor, but not always all of it. */
  events: (run: string, after: number) => call('events', [run, after], z.array(eventSchema)),
  /** The oldest request of the agent that has no answer yet, or none. */
  requests: (run: string) => call('requests', [run], z.array(requestSchema)),
  /** Checks and pushes. Each request is pushed at most once, and asking again gives the first result. */
  publish: (run: string, request: string, allowed: AllowedPush) => callAndWait('publish', [run, request, allowed], publishResult),
  /** The result of an earlier `publish`, if it began one. Begins nothing. */
  published: (run: string, request: string) => callAndWait('published', [run, request], publishResult.nullable()),
  answer: (run: string, request: string, answer: { ok: boolean; message: string }) => call('answer', [run, request, answer], nothing),
  stop: (run: string) => call('stop', [run], nothing),
  remove: (run: string) => call('remove', [run], nothing),
  list: () => call('list', [], z.array(z.string())),
}
