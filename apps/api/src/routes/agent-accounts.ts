/**
 * A person's own sign-in to Claude Code. The program signs in with Anthropic itself, in a
 * container, and keeps the credential in a volume that Sprout never reads. This passes on what the
 * program prints and the code the person pastes, and stores neither.
 */
import { and, eq, gt, isNull, lt, or, sql } from 'drizzle-orm'
import { type Context, Hono } from 'hono'
import { z } from 'zod'
import { stopPendingStarts } from '../agents/account-change.ts'
import { claudeRevision as revisionOf } from '../agents/identity.ts'
import { RunnerRefusal, TIMEOUT_MS, runner, runnerInstalled } from '../agents/runner.ts'
import { type AppEnv, requireSession } from '../auth.ts'
import { db } from '../db/client.ts'
import { agentAccounts } from '../db/schema.ts'
import { ApiError, jsonBody } from '../http.ts'
import { LIMITS, countAttempt } from '../rate-limit.ts'

/**
 * The `revision` that the page showed: whose account it is, and how often that has changed. The owner
 * is part of it because a tab can outlive its session. What it asks for then comes with the cookie of
 * whoever signed in after that, whose account can have changed just as often.
 */
const revision = z.string().regex(/^[\da-f-]{36}\.\d+$/, 'Must be the revision that was shown')
const startBody = z.object({
  revision,
  /** A Claude plan, or API billing through Anthropic's Console. */
  method: z.enum(['subscription', 'console']),
})
const codeBody = z.object({
  revision,
  code: z
    .string()
    .trim()
    .min(1)
    .max(5000)
    .regex(/^[^\p{Cc}]+$/u, 'Must be a single line'),
})
const cancelBody = z.object({ revision })

const provider = 'claude'

async function find(userId: string) {
  const [account] = await db
    .select()
    .from(agentAccounts)
    .where(and(eq(agentAccounts.userId, userId), eq(agentAccounts.provider, provider)))
  return account ?? null
}
type Account = NonNullable<Awaited<ReturnType<typeof find>>>

/**
 * Longer than a call to the runner can take, so it only runs out if the API was stopped in between.
 * Dismissing can make more than one call, but those name the attempt and cannot hit a newer one.
 */
const CLAIM_MS = TIMEOUT_MS + 30_000

/**
 * Starts or removes a sign-in while no other request does. The runner takes one call after the
 * other, but what is saved here follows later, and could otherwise overwrite what a newer request
 * has saved. A row lock would hold one of the few database connections for as long as the runner takes.
 *
 * No run starts with the account meanwhile either: see `reserveAccount` in `agents/worker.ts`.
 *
 * `work` gets the account as it is now that nobody else can start or remove a sign-in. Before it replaces or
 * removes the sign-in, it has to call `noStarts`.
 */
async function alone<T>(
  id: string,
  work: (
    save: (changes: Omit<Partial<Account>, 'revision'>) => Promise<unknown>,
    account: Account,
    noStarts: () => Promise<void>,
  ) => Promise<T>,
): Promise<T> {
  let busyUntil = new Date(Date.now() + CLAIM_MS)
  const [account] = await db
    .update(agentAccounts)
    .set({ busyUntil })
    .where(and(eq(agentAccounts.id, id), or(isNull(agentAccounts.busyUntil), lt(agentAccounts.busyUntil, new Date()))))
    .returning()
  const isBusy = () => new ApiError(409, 'conflict', 'This account is being connected or disconnected right now. Try again in a moment.')
  if (!account) throw isBusy()
  const mine = () => and(eq(agentAccounts.id, id), eq(agentAccounts.busyUntil, busyUntil))
  const noStarts = async () => {
    await stopPendingStarts(id)
    // That can have taken long. If the claim ran out meanwhile, a run may have started to use the account.
    const until = new Date(Date.now() + CLAIM_MS)
    const [held] = await db
      .update(agentAccounts)
      .set({ busyUntil: until })
      .where(and(mine(), gt(agentAccounts.busyUntil, new Date())))
      .returning({ id: agentAccounts.id })
    if (!held) throw isBusy()
    busyUntil = until
  }
  try {
    return await work((changes) => db.update(agentAccounts).set({ ...changes, ...nextRevision }).where(mine()), account, noStarts)
  } finally {
    await db.update(agentAccounts).set({ busyUntil: null }).where(mine())
  }
}

/**
 * Refuses what was asked for on a page that is out of date, which would otherwise hit an attempt or
 * a sign-in that the person did not see there. Only means something while the account is claimed, or
 * if what follows names the attempt.
 */
function mustBeShown(userId: string, account: Account | null, shown: string) {
  if (revisionOf(userId, account) !== shown) throw new ApiError(409, 'conflict', CHANGED)
}

/** For every change to what the page shows and acts on. See the column. */
const nextRevision = { revision: sql`${agentAccounts.revision} + 1` }

/** For requests without a body. */
function shownRevision(c: Context<AppEnv>) {
  const shown = revision.safeParse(c.req.query('revision'))
  if (!shown.success) throw new ApiError(400, 'invalid_request', 'revision: Required')
  return shown.data
}

/** Forgets an attempt, unless another one has taken its place in the meantime. */
const endAttempt = (signInId: string, changes: Partial<Account> = {}) =>
  db
    .update(agentAccounts)
    .set({ ...changes, ...nextRevision, signInId: null })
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

/** Claims the account and hands over the attempt that the page showed, with how it is going now. */
async function withAttempt(
  userId: string,
  shown: string,
  work: (signInId: string, attempt: Awaited<ReturnType<typeof readAttempt>>) => Promise<void>,
) {
  const account = await find(userId)
  if (!account) {
    mustBeShown(userId, account, shown)
    throw new ApiError(409, 'conflict', ENDED)
  }
  await alone(account.id, async (_save, current) => {
    mustBeShown(userId, current, shown)
    const { signInId, volumeId } = current
    if (!signInId) throw new ApiError(409, 'conflict', ENDED)
    await work(signInId, await readAttempt(signInId, volumeId))
  })
}

async function overview(userId: string) {
  if (!runnerInstalled()) return { installed: false, claude: null }
  let account = await find(userId)
  let signIn: { id: string; state: string; output: string } | null = null
  // Again if that attempt is over, because by then another page can have started the next one. The
  // revision must never be newer than what is shown with it.
  while (account?.signInId && !signIn) {
    const { signInId, volumeId } = account
    const attempt = await readAttempt(signInId, volumeId)
    if (attempt) signIn = { id: signInId, ...attempt }
    else account = await find(userId)
  }
  // Signing in is likely to come next, and would have to wait for this.
  if (account?.status !== 'connected' && !signIn) void runner.prepare().catch(() => {})
  return {
    installed: true,
    claude: {
      revision: revisionOf(userId, account),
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

const ENDED = 'This sign-in has ended. Start again.'
const CHANGED = 'This sign-in has changed since the page was loaded, so nothing was done. Look at it again first.'

/**
 * Mounted at `/account/agents`. Browser sessions only, so that a leaked API token cannot use them.
 * Whatever changes the account needs the `revision` that the page showed.
 */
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
    const { method, revision: shown } = c.req.valid('json')
    await alone(id, async (save, current, noStarts) => {
      // Another page may have connected an account, which signing in again would replace.
      mustBeShown(userId, current, shown)
      await noStarts()
      const signInId = await relay(
        runner.startSignIn(volumeId, method),
        'Claude Code is busy with this account: a run is using it, or a sign-in is under way. One that nobody finishes ends after 10 minutes.',
      )
      await save({ signInId })
    })
    return c.json(await overview(userId), 201)
  })

  /**
   * Hands the code to Claude Code. It is not stored, logged or sent back. This does not claim the
   * account: the runner is told which attempt the code is for, and refuses if that has been replaced.
   */
  .post('/claude/sign-in/code', jsonBody(codeBody), async (c) => {
    const userId = c.var.auth.user.id
    countAttempt(c, LIMITS.agentCodePerUser, userId)
    const { code, revision: shown } = c.req.valid('json')
    const account = await find(userId)
    mustBeShown(userId, account, shown)
    if (!account?.signInId) throw new ApiError(409, 'conflict', ENDED)
    await relay(runner.enterCode(account.signInId, code), ENDED)
    return c.body(null, 204)
  })

  /**
   * Cancels the attempt, which then still shows how it ended. That does not change the revision, nor
   * does an attempt that fails by itself, so this never clears away one that has ended: the person
   * may not have seen that yet.
   */
  .post('/claude/sign-in/cancel', jsonBody(cancelBody), async (c) => {
    const userId = c.var.auth.user.id
    await withAttempt(userId, c.req.valid('json').revision, async (signInId, attempt) => {
      // It has just succeeded, or nothing came of it. The answer shows which.
      if (!attempt) return
      if (attempt.state !== 'waiting') throw new ApiError(409, 'conflict', CHANGED)
      await runner.cancelSignIn(signInId).catch((error: unknown) => {
        if (!(error instanceof RunnerRefusal)) throw error
      })
    })
    return c.json(await overview(userId))
  })

  /**
   * Clears away an attempt that has ended, and never cancels one. One that may have left a sign-in
   * behind stays until that is known or the account is removed.
   */
  .delete('/claude/sign-in', async (c) => {
    const userId = c.var.auth.user.id
    await withAttempt(userId, shownRevision(c), async (signInId, attempt) => {
      if (attempt?.state === 'waiting') throw new ApiError(409, 'conflict', 'This sign-in is still under way. Cancel it first.')
      if (attempt && attempt.state !== 'unknown') await endAttempt(signInId)
    })
    return c.json(await overview(userId))
  })

  /** Signs out and deletes the volume. Answers with what Claude Code said about it. */
  .delete('/claude', async (c) => {
    const userId = c.var.auth.user.id
    const shown = shownRevision(c)
    const account = await find(userId)
    if (!account) {
      mustBeShown(userId, account, shown)
      return c.json({ output: '' })
    }
    return alone(account.id, async (save, current, noStarts) => {
      mustBeShown(userId, current, shown)
      await noStarts()
      const { output } = await relay(runner.removeAccount(account.volumeId), 'A run is using this account. Stop it first.')
      await save({ status: 'disconnected', kind: null, expiresAt: null, signInId: null })
      return c.json({ output })
    })
  })
