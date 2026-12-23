/**
 * A person's own sign-in to Claude Code. The program signs in with Anthropic itself, in a
 * container, and keeps the credential in a volume that Sprout never reads. This passes on what the
 * program prints and the code the person pastes, and stores neither.
 */
import { and, eq } from 'drizzle-orm'
import { type Context, Hono } from 'hono'
import { z } from 'zod'
import { RunnerRefusal, runner, runnerInstalled } from '../agents/runner.ts'
import { type AppEnv, requireSession } from '../auth.ts'
import { db } from '../db/client.ts'
import { agentAccounts } from '../db/schema.ts'
import { ApiError, jsonBody } from '../http.ts'
import { LIMITS, countAttempt } from '../rate-limit.ts'

const startBody = z.object({
  /** A Claude plan, or API billing through Anthropic's Console. */
  method: z.enum(['subscription', 'console']),
})
const codeBody = z.object({
  code: z
    .string()
    .trim()
    .min(1)
    .max(5000)
    .regex(/^[^\p{Cc}]+$/u, 'Must be a single line'),
})

const provider = 'claude'

async function find(userId: string) {
  const [account] = await db
    .select()
    .from(agentAccounts)
    .where(and(eq(agentAccounts.userId, userId), eq(agentAccounts.provider, provider)))
  return account ?? null
}
type Account = NonNullable<Awaited<ReturnType<typeof find>>>

/** Forgets an attempt, unless another one has taken its place in the meantime. */
const endAttempt = (signInId: string, changes: Partial<Account> = {}) =>
  db
    .update(agentAccounts)
    .set({ ...changes, signInId: null })
    .where(eq(agentAccounts.signInId, signInId))

/**
 * How the attempt is going, or null if there is none. One that succeeded is saved here, so it
 * counts also if the page was closed right after the code was entered.
 */
async function readAttempt(signInId: string) {
  try {
    const attempt = await runner.signIn(signInId)
    if (attempt.state !== 'done') return { state: attempt.state, output: attempt.output }
    const { kind, expiresAt } = attempt.account
    await endAttempt(signInId, { status: 'connected', kind, expiresAt: expiresAt ? new Date(expiresAt) : null })
  } catch (error) {
    if (!(error instanceof RunnerRefusal && error.code === 'not_found')) throw error
    await endAttempt(signInId)
  }
  return null
}

async function overview(userId: string) {
  if (!runnerInstalled()) return { installed: false, claude: null }
  let account = await find(userId)
  const signIn = account?.signInId ? await readAttempt(account.signInId) : null
  if (account?.signInId && !signIn) account = await find(userId)
  return {
    installed: true,
    claude: {
      status: account?.status ?? 'disconnected',
      kind: account?.kind ?? null,
      expiresAt: account?.expiresAt ?? null,
      signIn,
    },
  }
}

/** Turns what the runner refused into an answer for the person. */
async function relay<T>(work: Promise<T>, conflict: string): Promise<T> {
  try {
    return await work
  } catch (error) {
    if (!(error instanceof RunnerRefusal)) throw error
    if (error.code === 'invalid') throw new ApiError(400, 'invalid_request', 'That was not accepted. Try again.')
    throw new ApiError(409, 'conflict', conflict)
  }
}

async function currentAttempt(c: Context<AppEnv>) {
  const signInId = (await find(c.var.auth.user.id))?.signInId
  if (!signInId) throw new ApiError(409, 'conflict', ENDED)
  return signInId
}

const ENDED = 'This sign-in has ended. Start again.'

/** Mounted at `/account/agents`. Browser sessions only, so that a leaked API token cannot use them. */
export const agentAccountRoutes = new Hono<AppEnv>()
  .use(async (c, next) => {
    requireSession(c.var.auth)
    await next()
  })

  .get('/', async (c) => c.json(await overview(c.var.auth.user.id)))

  /** Starts Claude Code's sign-in. What it prints then comes with `GET /`. */
  .post('/claude/sign-in', jsonBody(startBody), async (c) => {
    const userId = c.var.auth.user.id
    countAttempt(c, LIMITS.agentSignInPerUser, userId)
    await db.insert(agentAccounts).values({ userId, provider }).onConflictDoNothing()
    const { id, volumeId } = (await find(userId))!
    const signInId = await relay(
      runner.startSignIn(volumeId, c.req.valid('json').method),
      'Claude Code is busy with this account: a run is using it, or a sign-in is under way. One that nobody finishes ends after 10 minutes.',
    )
    await db.update(agentAccounts).set({ signInId }).where(eq(agentAccounts.id, id))
    return c.json(await overview(userId), 201)
  })

  /** Hands the code to Claude Code. It is not stored, logged or sent back. */
  .post('/claude/sign-in/code', jsonBody(codeBody), async (c) => {
    countAttempt(c, LIMITS.agentCodePerUser, c.var.auth.user.id)
    await relay(runner.enterCode(await currentAttempt(c), c.req.valid('json').code), ENDED)
    return c.body(null, 204)
  })

  /** Cancels the attempt, or clears away one that has ended. */
  .delete('/claude/sign-in', async (c) => {
    const { user } = c.var.auth
    const signInId = (await find(user.id))?.signInId
    if (signInId) {
      await runner.cancelSignIn(signInId).catch((error: unknown) => {
        if (!(error instanceof RunnerRefusal)) throw error
      })
      // It may have succeeded just before.
      if (await readAttempt(signInId)) await endAttempt(signInId)
    }
    return c.json(await overview(user.id))
  })

  /** Signs out and deletes the volume. Answers with what Claude Code said about it. */
  .delete('/claude', async (c) => {
    const account = await find(c.var.auth.user.id)
    if (!account) return c.json({ output: '' })
    const { output } = await relay(runner.removeAccount(account.volumeId), 'A run is using this account. Stop it first.')
    await db
      .update(agentAccounts)
      .set({ status: 'disconnected', kind: null, expiresAt: null, signInId: null })
      .where(eq(agentAccounts.id, account.id))
    return c.json({ output })
  })
