/**
 * Calls the runner, the separate service that starts containers for agents. See `apps/runner` and
 * docs/agents-design.md. Without its address and secret, agents are not installed here.
 */
import { z } from 'zod'
import { ApiError } from '../http.ts'

/** Starting something can include the runner's test of the network, which starts containers of its own. */
export const TIMEOUT_MS = 150_000

export type SignInMethod = 'subscription' | 'console'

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

/** Never logs the arguments, because one of them can be a sign-in code. */
async function call<T>(name: string, values: unknown[], schema: z.ZodType<T>): Promise<T> {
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
      signal: AbortSignal.timeout(TIMEOUT_MS),
    })
    status = response.status
    body = await response.json()
  } catch (error) {
    const { name: kind, cause } = error as Error & { cause?: { code?: string } }
    console.error(`The runner could not be reached for ${name}:`, cause?.code ?? kind)
    throw unavailable()
  }
  const refusal = z.object({ error: z.object({ code: z.string(), message: z.string() }) }).safeParse(body).data?.error
  if (refusal && ['invalid', 'not_found', 'conflict'].includes(refusal.code)) throw new RunnerRefusal(refusal.code, refusal.message)
  const result = z.object({ result: schema }).safeParse(body)
  if (status !== 200 || !result.success) {
    console.error(`The runner answered ${name} with ${status}:`, refusal?.message ?? 'not what was expected')
    throw unavailable()
  }
  return result.data.result
}

const nothing = z.null()

export const runner = {
  startSignIn: (account: string, method: SignInMethod) => call('startSignIn', [account, method], z.uuid()),
  signIn: (id: string) => call('signIn', [id], signInSchema),
  enterCode: (id: string, code: string) => call('enterCode', [id, code], nothing),
  cancelSignIn: (id: string) => call('cancelSignIn', [id], nothing),
  account: (account: string) => call('account', [account], accountSchema.nullable()),
  removeAccount: (account: string) => call('removeAccount', [account], z.object({ output })),
}
