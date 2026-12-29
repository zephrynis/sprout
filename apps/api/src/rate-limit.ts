import type { Context } from 'hono'
import { clientAddress } from './auth.ts'
import { ApiError } from './http.ts'

/**
 * Simple counters kept in memory: at most `limit` attempts per `windowMs` for each key.
 * Each API instance counts on its own, so with several instances the real limit is that
 * many times higher. That is still enough to stop password guessing and floods.
 */
interface Window {
  count: number
  resetsAt: number
}

const windows = new Map<string, Window>()

/** Lets tests that do a lot as one person start counting again. */
export const limitsForTests = { clear: () => windows.clear() }

// Forget finished windows, so the map does not grow with every address ever seen.
const sweep = setInterval(() => {
  const now = Date.now()
  for (const [key, window] of windows) if (window.resetsAt <= now) windows.delete(key)
}, 60_000)
sweep.unref()

export interface Limit {
  /** Names what is being limited; part of the counter's key. */
  name: string
  limit: number
  windowMs: number
}

/** Who a request is counted against when limiting by address. */
export const addressOf = (c: Context) => clientAddress(c) ?? 'unknown'

/**
 * Counts one attempt against `subject` (an address, an email, a user id) and ends the
 * request with 429 if that goes over the limit.
 */
export function countAttempt(c: Context, rule: Limit, subject: string) {
  const key = `${rule.name}:${subject}`
  const now = Date.now()
  let window = windows.get(key)
  if (!window || window.resetsAt <= now) {
    window = { count: 0, resetsAt: now + rule.windowMs }
    windows.set(key, window)
  }
  window.count += 1
  if (window.count > rule.limit) {
    const seconds = Math.ceil((window.resetsAt - now) / 1000)
    c.header('Retry-After', String(seconds))
    throw new ApiError(429, 'rate_limited', `Too many attempts. Try again in ${describe(seconds)}.`)
  }
}

/** Forgets the attempts counted against `subject`, e.g. once someone signs in successfully. */
export function clearAttempts(rule: Limit, subject: string) {
  windows.delete(`${rule.name}:${subject}`)
}

function describe(seconds: number) {
  if (seconds < 90) return 'a minute'
  return `${Math.ceil(seconds / 60)} minutes`
}

const MINUTE = 60_000

/**
 * The limits. Those keyed by address are generous, because a whole office, or everyone
 * behind a misconfigured proxy, can share one address. Guessing at one account is what
 * the tighter, per-account limits stop.
 */
export const LIMITS = {
  /** Wrong-password guesses at one account from one address. */
  signInPerAccountAndAddress: { name: 'sign-in:pair', limit: 10, windowMs: 10 * MINUTE },
  /** Guesses at one account from anywhere, so spreading them over many addresses does not help. */
  signInPerAccount: { name: 'sign-in:account', limit: 50, windowMs: 10 * MINUTE },
  signInPerAddress: { name: 'sign-in:address', limit: 100, windowMs: 10 * MINUTE },
  signUpPerAddress: { name: 'sign-up', limit: 20, windowMs: 60 * MINUTE },
  /** Checking the current password when changing the password or email. */
  passwordCheckPerUser: { name: 'password-check', limit: 10, windowMs: 10 * MINUTE },
  oauthRegisterPerAddress: { name: 'oauth-register', limit: 30, windowMs: 60 * MINUTE },
  oauthTokenPerAddress: { name: 'oauth-token', limit: 120, windowMs: MINUTE },
  /** Reading public projects, which takes no account. */
  publicReadPerAddress: { name: 'public-read', limit: 300, windowMs: MINUTE },
  ssoStartPerAddress: { name: 'sso-start', limit: 60, windowMs: 10 * MINUTE },
  /** Adding or reconnecting a connection, each of which calls the outside service. */
  connectPerUser: { name: 'connect', limit: 40, windowMs: 10 * MINUTE },
  /** Testing a connection or listing its repositories. */
  testConnectionPerUser: { name: 'connection-test', limit: 120, windowMs: 10 * MINUTE },
  /** Opening pull requests, which reads them from the host. */
  /** Changing something at a host through a person's own account. */
  pullRequestActionPerUser: { name: 'pull-request-action', limit: 60, windowMs: 10 * MINUTE },
  /** Having a guide written, besides the workspace's own limit. */
  writeGuidePerUser: { name: 'guide', limit: 30, windowMs: 10 * MINUTE },
  /** Trying out a model, which sends it a request. */
  connectAiPerUser: { name: 'ai-connect', limit: 20, windowMs: 10 * MINUTE },
  /** Starting a sign-in to Claude Code, each of which starts containers. */
  agentSignInPerUser: { name: 'agent-sign-in', limit: 20, windowMs: 10 * MINUTE },
  /** Showing what a run would be sent, starting one and stopping one, which ask the code host or the runner. */
  agentRunPerUser: { name: 'agent-run', limit: 60, windowMs: 10 * MINUTE },
  agentCodePerUser: { name: 'agent-code', limit: 30, windowMs: 10 * MINUTE },
  /** Looking at the rules of the branches that agents' pull requests go into. */
  agentProtectionPerUser: { name: 'agent-protection', limit: 120, windowMs: 10 * MINUTE },
  readPullRequestPerUser: { name: 'pull-request-read', limit: 600, windowMs: 10 * MINUTE },
} satisfies Record<string, Limit>
