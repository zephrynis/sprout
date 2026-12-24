/**
 * A person's own sign-in to Claude Code. The program signs in with Anthropic itself, in a
 * container, and keeps the credential in a volume that Sprout never reads. This passes on what the
 * program prints and the code the person pastes, and stores neither.
 */
import { and, eq, isNull, lt, or } from 'drizzle-orm'
import { type Context, Hono } from 'hono'
import { z } from 'zod'
import { RunnerRefusal, TIMEOUT_MS, runner, runnerInstalled } from '../agents/runner.ts'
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

/** Longer than a call to the runner can take. It only runs out if the API was stopped in between. */
const CLAIM_MS = TIMEOUT_MS + 30_000

/**
 * Starts or removes a sign-in while no other request does. The runner takes one call after the
 * other, but what is saved here follows later, and could otherwise overwrite what a newer request
 * has saved. A row lock would hold one of the few database connections for as long as the runner takes.
 */
async function alone<T>(id: string, work: (save: (changes: Partial<Account>) => Promise<unknown>) => Promise<T>): Promise<T> {
  const busyUntil = new Date(Date.now() + CLAIM_MS)
  const claimed = await db
    .update(agentAccounts)
    .set({ busyUntil })
    .where(and(eq(agentAccounts.id, id), or(isNull(agentAccounts.busyUntil), lt(agentAccounts.busyUntil, new Date()))))
    .returning({ id: agentAccounts.id })
  if (claimed.length === 0) {
    throw new ApiError(409, 'conflict', 'This account is being connected or disconnected right now. Try again in a moment.')
  }
  const mine = and(eq(agentAccounts.id, id), eq(agentAccounts.busyUntil, busyUntil))
  try {
    return await work((changes) => db.update(agentAccounts).set(changes).where(mine))
  } finally {
    await db.update(agentAccounts).set({ busyUntil: null }).where(mine)
  }
}

/** Forgets an attempt, unless another one has taken its place in the meantime. */
const endAttempt = (signInId: string, changes: Partial<Account> = {}) =>
  db
    .update(agentAccounts)
    .set({ ...changes, signInId: null })
    .where(eq(agentAccounts.signInId, signInId))

/**
 * How the attempt is going, or null if there is nothing more to say about it. What came of it is
 * saved here, so it counts also if the page was closed right after the code was entered.
 */
async function readAttempt(signInId: string, volumeId: string) {
  let details: { kind: string; expiresAt: string | null } | null
  try {
    const attempt = await runner.signIn(signInId)
    if (attempt.state !== 'done') return { state: attempt.state, output: attempt.output }
    details = attempt.account
  } catch (error) {
    if (!(error instanceof RunnerRefusal && error.code === 'not_found')) throw error
    // The attempt is gone, but it may have left a sign-in behind.
    try {
      details = await runner.account(volumeId)
    } catch {
      return { state: 'unknown' as const, output: '' }
    }
  }
  await endAttempt(signInId, {
    status: details ? 'connected' : 'disconnected',
    kind: details?.kind ?? null,
    expiresAt: details?.expiresAt ? new Date(details.expiresAt) : null,
  })
  return null
}

async function overview(userId: string) {
  if (!runnerInstalled()) return { installed: false, claude: null }
  let account = await find(userId)
  const signIn = account?.signInId ? await readAttempt(account.signInId, account.volumeId) : null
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
    await alone(id, async (save) => {
      const signInId = await relay(
        runner.startSignIn(volumeId, c.req.valid('json').method),
        'Claude Code is busy with this account: a run is using it, or a sign-in is under way. One that nobody finishes ends after 10 minutes.',
      )
      await save({ signInId })
    })
    return c.json(await overview(userId), 201)
  })

  /** Hands the code to Claude Code. It is not stored, logged or sent back. */
  .post('/claude/sign-in/code', jsonBody(codeBody), async (c) => {
    countAttempt(c, LIMITS.agentCodePerUser, c.var.auth.user.id)
    await relay(runner.enterCode(await currentAttempt(c), c.req.valid('json').code), ENDED)
    return c.body(null, 204)
  })

  /**
   * Cancels the attempt, which then still shows how it ended, or clears away one that has ended.
   * One that may have left a sign-in behind stays until that is known or the account is removed.
   */
  .delete('/claude/sign-in', async (c) => {
    const { user } = c.var.auth
    const account = await find(user.id)
    if (account?.signInId) {
      const { signInId, volumeId } = account
      const attempt = await readAttempt(signInId, volumeId)
      if (attempt?.state === 'waiting') {
        await runner.cancelSignIn(signInId).catch((error: unknown) => {
          if (!(error instanceof RunnerRefusal)) throw error
        })
      } else if (attempt && attempt.state !== 'unknown') {
        await endAttempt(signInId)
      }
    }
    return c.json(await overview(user.id))
  })

  /** Signs out and deletes the volume. Answers with what Claude Code said about it. */
  .delete('/claude', async (c) => {
    const account = await find(c.var.auth.user.id)
    if (!account) return c.json({ output: '' })
    return alone(account.id, async (save) => {
      const { output } = await relay(runner.removeAccount(account.volumeId), 'A run is using this account. Stop it first.')
      await save({ status: 'disconnected', kind: null, expiresAt: null, signInId: null })
      return c.json({ output })
    })
  })
