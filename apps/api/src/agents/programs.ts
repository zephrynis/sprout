/**
 * The programs that can do an agent's work, and whose sign-in to them a run uses. Which of them there are
 * is for the operator to decide, who installs them at the runner.
 */
import { and, eq, inArray } from 'drizzle-orm'
import { z } from 'zod'
import type { Auth } from '../auth.ts'
import { db } from '../db/client.ts'
import { agentAccounts } from '../db/schema.ts'
import { ApiError } from '../http.ts'
import { type InstalledAgent, type SignInMethod, runner } from './runner.ts'

export const agentName = z.enum(['claude', 'codex'])
export type AgentName = z.infer<typeof agentName>

/** What a run may usually take. The worker checks the sign-in again with the limit that the runner names. */
export const USUAL_RUN_MS = 60 * 60_000

export const PROGRAMS: Record<AgentName, { title: string; methods: SignInMethod[] }> = {
  claude: { title: 'Claude Code', methods: ['subscription', 'console'] },
  codex: { title: 'Codex', methods: ['subscription', 'api_key'] },
}

/** Of a run, whose column is any text to the database. */
export const titleOf = (agent: string) => PROGRAMS[agentName.catch('claude').parse(agent)].title

/** As the runner checks it again. Empty is the same as none: the program then chooses. */
export const modelName = z
  .string()
  .trim()
  .max(100)
  .regex(/^([A-Za-z0-9][A-Za-z0-9._:-]*)?$/, 'Not the name of a model')
  .nullish()
  .transform((name) => name || null)

type Account = typeof agentAccounts.$inferSelect

/**
 * Whose sign-in to a program it is, and how often that has changed. See `revision` in the schema. That of one
 * program is never that of another.
 */
export const accountRevision = (userId: string, agent: AgentName, account: Pick<Account, 'revision'> | null | undefined) =>
  `${userId}.${agent === 'claude' ? '' : `${agent}.`}${account?.revision ?? 0}`

const refuse = (code: string, message: string) => new ApiError(409, code, message)

/** What keeps a run from using this sign-in, or null if nothing does. */
function problemWithAccount(account: Pick<Account, 'status' | 'signInId' | 'expiresAt'> | undefined) {
  if (account?.status !== 'connected') return 'not_connected'
  // Until someone has looked at how it went, it is not known whose sign-in is there.
  if (account.signInId) return 'sign_in_begun'
  if (account.expiresAt && account.expiresAt.getTime() < Date.now() + USUAL_RUN_MS) return 'expires_soon'
  return null
}

const KEEP_MS = 60_000
const onlyClaude: InstalledAgent[] = [{ name: 'claude', models: [] }]
let known: { agents: InstalledAgent[]; url: string | undefined; until: number } | null = null

/** What is installed. While the runner cannot say, what it said last, or what every runner has. */
export async function installedAgents(): Promise<InstalledAgent[]> {
  const url = process.env.SPROUT_RUNNER_URL
  if (known?.url !== url) known = null
  if (known && known.until > Date.now()) return known.agents
  try {
    known = { agents: await runner.agents(), url, until: Date.now() + KEEP_MS }
    return known.agents
  } catch {
    return known?.agents ?? onlyClaude
  }
}

/**
 * The person's sign-in that a run would use. `wanted` is what they chose. Without that it is `usual` if a run can
 * use that, and otherwise the first that it can. If there is none, `mustBeReady` says what is missing. `shown` is
 * the sign-in they agreed to.
 */
export async function findAgentAccount(
  auth: Auth,
  { wanted, usual, shown, changed }: { wanted?: AgentName; usual?: AgentName; shown?: string; changed: () => ApiError },
): Promise<{ agent: AgentName; account: Account | undefined; mustBeReady: () => Account }> {
  const accounts = await db.select().from(agentAccounts).where(and(eq(agentAccounts.userId, auth.user.id), inArray(agentAccounts.provider, agentName.options)))
  const installed = (await installedAgents()).map(({ name }) => name)
  const of = (name: AgentName) => accounts.find(({ provider }) => provider === name)
  const order = [...(usual ? [usual] : []), ...installed].filter((name) => installed.includes(name))
  const ready = order.find((name) => !problemWithAccount(of(name)))
  const connected = order.find((name) => of(name)?.status === 'connected')
  const agent = wanted ?? ready ?? connected ?? order[0] ?? 'claude'
  const account = of(agent)
  // First, so that whoever signed out or in again since is shown that, and not only what is missing now.
  if (shown !== undefined && shown !== accountRevision(auth.user.id, agent, account)) throw changed()
  const { title } = PROGRAMS[agent]
  return {
    agent,
    account,
    mustBeReady() {
      if (!installed.includes(agent)) throw refuse('not_installed', `${title} is not installed here.`)
      const problem = problemWithAccount(account)
      if (!account || problem === 'not_connected') {
        const possible = wanted || installed.length < 2 ? title : installed.map((name) => PROGRAMS[name].title).join(' or ')
        throw refuse('not_signed_in', `Connect ${possible} in your account settings first.`)
      }
      if (problem === 'sign_in_begun') throw refuse('not_signed_in', `A sign-in to ${title} was begun. Finish it or clear it away in your account settings first.`)
      if (problem === 'expires_soon') throw refuse('expires_soon', `Your sign-in to ${title} ends before the work could be done. Connect it again first.`)
      return account
    },
  }
}

/** What someone can choose from when they start something, and which of it a run could use now. */
export async function agentChoices(userId: string) {
  const accounts = await db.select().from(agentAccounts).where(eq(agentAccounts.userId, userId))
  return (await installedAgents()).map(({ name, models }) => ({
    name,
    title: PROGRAMS[name].title,
    /** And stays so for long enough. */
    isConnected: accounts.some((account) => account.provider === name && !problemWithAccount(account)),
    /** To suggest. Others are fine, too. */
    models,
  }))
}
