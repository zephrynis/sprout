/**
 * Runs agents in Docker containers. See docs/agents-design.md, sections 3 and 5.
 *
 * Every container that needs the network gets a private one, which has no way out but a gateway
 * container of its own. A network, its gateway and what else is on it are called a cell here.
 *
 * Nothing is kept outside Docker, so that a restarted runner finds everything again: what
 * containers printed is read from their logs, and what must be remembered besides that is a
 * note: an empty volume whose labels hold the value. Docker never changes the labels of a volume
 * that exists, so the first note under a name counts.
 *
 * The programs inside the containers are named in the configuration: see `../programs.ts`.
 */
import { createHash, randomBytes, randomUUID } from 'node:crypto'
import { setTimeout as sleep } from 'node:timers/promises'
import { z } from 'zod'
import { RunnerError } from '../error.ts'
import { rangesOf } from '../gateway/addresses.ts'
import type { GatewayAnswer, GatewayConfig, GatewayLine, Grant } from '../gateway/gateway.ts'
import type { ProbeConfig } from '../gateway/probe.ts'
import {
  type AgentName,
  type AllowedPush,
  type Answer,
  type FetchInput,
  type SignInMethod,
  type StageInput,
  type WorkInput,
  agentAskSchema,
  agentNameSchema,
  allowedPushSchema,
  answerSchema,
  cursorSchema,
  fetchInputSchema,
  idSchema,
  parse,
  signInCodeSchema,
  signInMethodSchema,
  stageSchema,
  workInputSchema,
} from '../input.ts'
import {
  type AccountDetails,
  type AccountId,
  type AgentRequest,
  type Cursor,
  type InstalledAgent,
  type Limits,
  type PublishResult,
  type RequestId,
  type RunId,
  type RunStatus,
  type Runner,
  type RunnerEvent,
  type RunnerEventBody,
  type SignInId,
  type SignInStatus,
  type Stage,
  type StageEnd,
  type StageStatus,
  cutText,
  maxEventFiles,
} from '../runner.ts'
import { type Container, Engine, EngineError, type Labels, maxLineBytes, printsTooMuch } from './engine.ts'

export interface Program {
  image: string
  /** Replaces whatever the image would start. */
  command: string[]
}

/** One program that can do the work, such as Claude Code. Its containers never see the account of another. */
export interface AgentConfig {
  /** Where its containers have the account's volume. */
  home: string
  programs: {
    /** Sign in, with the account at `home`. Read the code from standard input, if they need one. */
    signIn: Partial<Record<SignInMethod, Program>>
    /** Says whether there is a sign-in at `home`. Has no network. Must fail if it cannot tell. */
    account: Program
    /** Ends the sign-in at `home`. What it prints is shown to the person. */
    signOut: Program
    /** Deletes everything at `home` but the sign-in. Has no network. */
    clear: Program
    /** Gets `{ prompt, turns }`, `model` if one was chosen, and `readOnly` if it may only read files. */
    agent: Program
  }
  /**
   * Makes a reader for what `agent` prints, which then gets it line by line from the start. The last
   * line can be cut off, if the agent was ended.
   */
  reader(): (line: string) => AgentOutput[]
  /** The only ones its containers can reach, as `name:port`. */
  hosts: string[]
  /** Whether `agent` has the working files at /work. One that does without works on them only through the tools. */
  seesFiles: boolean
  /** Models to suggest, by the names the program takes. It takes others, too. */
  models: string[]
}

/**
 * Set by the operator. The programs get their input as one line of JSON on standard input, and
 * except for `signIn`, `signOut`, `clear`, `tools` and `agent` they give their result as the last line they print.
 */
export interface DockerConfig {
  /** Starts every name, so that several installations can share one Docker. */
  name: string
  socketPath: string
  /** Built from the Dockerfile in this package. */
  gatewayImage: string
  programs: {
    /** Gets a `FetchInput` and writes to /clean, which the tools can only read. */
    fetch: Program
    /** Lists the files at /work that differ from /clean. Can only read both, and has no network. */
    changes: Program
    /**
     * Gets `{ request, rules }`, which is an `AllowedPush` without its address and token. Reads the
     * commits at /drop and the history at /clean, and writes what passes to /checked. Has no network.
     */
    check: Program
    /** Gets `{ request, allowed, commits }`. Can only read /clean and /checked. */
    push: Program
    /** Serves commands to the agent at http://tools:8811 and works on /work. Not trusted by anyone else. */
    tools: Program
  }
  /** The programs that can do the work. */
  agents: { claude: AgentConfig } & Partial<Record<AgentName, AgentConfig>>
  /** What commands can reach, as `name:port`. Fetching and pushing can only reach the host in their input. */
  hosts: { tools: string[] }
  /**
   * Lets commands reach every host with a public address, and not only those on their list. Whatever
   * the agent can read can then be sent anywhere.
   */
  openInternet: boolean
  /** Hosts from any list that may have a private address, such as a package mirror. */
  privateHosts: string[]
  /** Public addresses and ranges that commands must not reach all the same, such as the operator's own machines. */
  blockedAddresses: string[]
  limits: Limits
  /**
   * When the containers that check and push are ended. A little more than the five minutes after which
   * the programs give up by themselves, because a program can hang and a part of git can outlive it.
   */
  checkMs: number
  pushMs: number
  /**
   * Ends an agent that prints more than this, because it is all kept on the host's disk. Counts what
   * Docker adds to each line, too. A single line of more than `maxLineBytes` also ends it.
   */
  maxOutputBytes: number
  /** The largest file that fetching may write, and so the largest repository: all of it comes in one. */
  maxRepositoryBytes: number
  /** Memory in bytes. */
  resources: { agent: Resources; tools: Resources }
}

export interface Resources {
  memory: number
  cpus: number
}

export type AgentOutput = { event: RunnerEventBody } | { end: Extract<StageEnd, { outcome: 'failed' | 'timed_out' }> }

const megabyte = 1024 * 1024

export const defaultDockerLimits: Pick<DockerConfig, 'checkMs' | 'pushMs' | 'maxOutputBytes' | 'maxRepositoryBytes' | 'resources'> = {
  checkMs: 5.5 * 60_000,
  pushMs: 5.5 * 60_000,
  maxOutputBytes: 200_000_000,
  maxRepositoryBytes: 2_000_000_000,
  resources: {
    agent: { memory: 1024 * megabyte, cpus: 0.5 },
    tools: { memory: 3072 * megabyte, cpus: 1.5 },
  },
}

export type Kind = 'gateway' | 'prepare' | 'probe' | 'signIn' | 'signOut' | 'account' | 'clear' | 'fetch' | 'changes' | 'check' | 'push' | 'agent' | 'tools'

/** The agent and the tools share a group, so that each can change the files of the other. */
export const users: Record<Kind, string> = {
  gateway: '5000:5000',
  prepare: '0:0',
  probe: '5000:5000',
  signIn: '1000:3000',
  signOut: '1000:3000',
  account: '1000:3000',
  clear: '1000:3000',
  agent: '1000:3000',
  tools: '2000:3000',
  fetch: '4000:3000',
  changes: '4000:3000',
  push: '6000:6000',
  check: '7000:7000',
}

/** Those a cell exists for. When it ends, the rest of the cell goes. */
export const mainKinds: Kind[] = ['signIn', 'fetch', 'push', 'agent']

/** The first whose networks can be cut off from the host as well. */
const minEngine = 28
const pidsLimit = 512
export const readyMs = 60 * 60_000
/** So that a check that fails is not made over and over only because pages are opened. */
export const prepareMs = 60_000
/** Signing in prints a few lines. Like all output it is kept on the host's disk. */
export const maxSignInBytes = 1_000_000
/** The most characters of it that are passed on. */
export const maxSignInText = 20_000
export const signOutMs = 60_000
/** Git prints little when it fetches, but passes on what the code host says, which can go on for ever. */
export const maxFetchOutput = 1_000_000
export const changesMs = 60_000
export const smallJob: Resources = { memory: 512 * megabyte, cpus: 1 }
/**
 * How much the check and the push may write to /tmp, as docs/agents-publishing.md works it out. Docker
 * keeps /tmp in memory and counts it as such, so each gets that much memory and one GB for git itself.
 */
export const checkTmp = 1_600_000_000
export const pushTmp = 600_000_000
export const withTmp = (tmpBytes: number) => ({ tmpBytes, resources: { memory: tmpBytes + 1024 * megabyte, cpus: 1 } })

export const label = {
  installation: 'sprout.agents',
  kind: 'sprout.kind',
  run: 'sprout.run',
  account: 'sprout.account',
  /** Which program an account is for, and which one works. */
  agent: 'sprout.agent',
  signIn: 'sprout.sign-in',
  request: 'sprout.request',
  rules: 'sprout.rules',
  cell: 'sprout.cell',
  value: 'sprout.value',
}

export const accountResult = z.object({
  signedIn: z.boolean(),
  kind: z.string().max(100).default(''),
  expiresAt: z.iso.datetime().nullable().default(null),
})
export const fetchResult = z.discriminatedUnion('ok', [
  z.object({ ok: z.literal(true) }),
  z.object({ ok: z.literal(false), message: z.string() }),
])
export const changesResult = z.array(z.object({ repository: z.string(), files: z.array(z.string()), total: z.int() }))
export const checkResult = z.discriminatedUnion('result', [
  z.object({ result: z.literal('checked'), commits: z.array(z.string()) }),
  z.object({ result: z.literal('refused'), reason: z.string() }),
])
export const pushResult = z.discriminatedUnion('result', [
  z.object({
    result: z.literal('pushed'),
    branches: z.array(z.object({ name: z.string(), before: z.string().nullable(), after: z.string(), rewritten: z.boolean() })),
  }),
  z.object({ result: z.literal('refused'), reason: z.string() }),
  z.object({ result: z.literal('unknown') }),
])

/** What a request to publish waits for next, or how it ended. */
type PublishStep = { wait: string } | { ended: PublishResult }

export type SignInEnd = 'cancelled' | 'timed_out' | 'failed'

interface CreateOptions {
  name?: string
  program: Program
  labels: Labels
  /** Without one, the container has no network at all. */
  networks?: Record<string, { Aliases?: string[] }>
  env?: Record<string, string>
  /** Volumes by where they are mounted. */
  volumes?: Record<string, { name: string; readOnly?: boolean }>
  resources?: Resources
  /** `once` closes standard input after the first writer. */
  stdin?: 'once' | 'open'
  capabilities?: string[]
  maxFileBytes?: number
  /** A hard limit on /tmp. Without one, only the limit on memory holds. */
  tmpBytes?: number
  /** When the run has to be over. From then on it is not started, and gets no input. */
  deadline?: number
}

interface Cell {
  id: string
  network: string
  gateway: string
  labels: Labels
  passwords: Record<string, string>
}

/** What is meant for a terminal. Some programs send it even where there is none. */
// eslint-disable-next-line no-control-regex
export const withoutColors = (text: string) => text.replace(/\x1b\[[0-9;?]*[A-Za-z]/g, '')

export const agentTitles: Record<AgentName, string> = { claude: 'Claude Code', codex: 'Codex' }

export const installedAgents = ({ agents }: Pick<DockerConfig, 'agents'>): InstalledAgent[] =>
  agentNameSchema.options.flatMap((name) => (agents[name] ? [{ name, models: agents[name].models }] : []))

/** The operator can take one away while people are still signed in to it. */
export function agentIn({ agents }: Pick<DockerConfig, 'agents'>, name: AgentName): AgentConfig {
  const agent = agents[name]
  if (!agent) throw new RunnerError('not_ready', `${agentTitles[name]} is not installed here.`)
  return agent
}

export function signInProgram({ programs }: AgentConfig, method: SignInMethod): Program {
  const program = programs.signIn[method]
  if (!program) throw new RunnerError('invalid', 'This program has no such way to sign in.')
  return program
}

/** By the labels of an account or an agent. Those from before there were several have none that says it. */
export const agentNamed = (labels: Labels | null | undefined): AgentName => agentNameSchema.safeParse(labels?.[label.agent]).data ?? 'claude'

export function mustBelongTo(labels: Labels | null | undefined, name: AgentName) {
  if (agentNamed(labels) !== name) throw new RunnerError('conflict', 'This account is for another program.')
}

/** Without the program, what it printed cannot be read any more, but the run can still end and be removed. */
export const readerFor = ({ agents }: Pick<DockerConfig, 'agents'>, labels: Labels): ((line: string) => AgentOutput[]) =>
  agents[agentNamed(labels)]?.reader() ?? (() => [])

const iso = (time: string) => new Date(time).toISOString()

const hasStatus = (error: unknown, ...statuses: number[]) => error instanceof EngineError && statuses.includes(error.status)

/** For tidying up, where something may already be gone or on its way out. */
async function ifThere(work: Promise<unknown>) {
  try {
    await work
  } catch (error) {
    if (!hasStatus(error, 404, 409)) throw error
  }
}

const stopKey = (run: RunId) => `stop-${run}`
/** Says that a push was about to begin, also if its container is gone later. */
const pushKey = (request: RequestId) => `push-${request}`

export function mustBeInTime(deadline: number) {
  if (Date.now() >= deadline) throw new RunnerError('timed_out', 'This run has taken as long as it may.')
}

export type Access = Pick<Grant, 'name' | 'hosts'> & Partial<Grant>

/** What the tools may reach. Nobody else gets more than a list. */
export const toolsAccess = ({ hosts, openInternet }: Pick<DockerConfig, 'hosts' | 'openInternet'>): Access => ({
  name: 'tools',
  hosts: hosts.tools,
  internet: openInternet,
  plain: true,
})

export const newPasswords = (all: Access[]) => Object.fromEntries(all.map(({ name }) => [name, randomBytes(24).toString('hex')]))

export const gatewayConfig = (
  { privateHosts, blockedAddresses }: Pick<DockerConfig, 'privateHosts' | 'blockedAddresses'>,
  all: Access[],
  passwords: Record<string, string>,
): GatewayConfig => ({
  grants: all.map(({ name, hosts, internet = false, plain = false, dropBox = false }) => ({
    name,
    password: passwords[name],
    hosts: hosts.map((host) => host.toLowerCase()),
    internet,
    plain,
    dropBox,
  })),
  privateHosts: privateHosts.map((host) => host.toLowerCase()),
  blockedAddresses,
})

/** Tells programs of the gateway. Those that ask nobody, such as Node's own `fetch`, need to be told more. */
export function proxyEnv(name: string, password: string): Record<string, string> {
  const address = `http://${name}:${password}@gateway:8080`
  const direct = 'tools,gateway,localhost,127.0.0.1'
  return {
    HTTPS_PROXY: address,
    https_proxy: address,
    NO_PROXY: direct,
    ...(name === 'tools' && { HTTP_PROXY: address, http_proxy: address, no_proxy: direct, NODE_USE_ENV_PROXY: '1' }),
  }
}

/** What the gateway has to refuse a test container in place of the agent or the tools. `inside` is as `address:port`. */
export function forbiddenFor(name: 'agent' | 'tools', { agents, hosts, openInternet }: Pick<DockerConfig, 'agents' | 'hosts' | 'openInternet'>, inside: string[]) {
  const within = ['169.254.169.254:80', '127.0.0.1:8080', ...inside]
  if (name === 'tools' && openInternet) return within
  // The test container in place of the agent has what Claude Code may reach.
  const own = name === 'tools' ? hosts.tools : agents.claude.hosts
  const others = [...new Set([...hosts.tools, ...Object.values(agents).flatMap((agent) => agent.hosts)])].filter((host) => !own.includes(host))
  return ['not-allowed.invalid:443', ...others, ...within]
}

export const hostOf = (url: string) => {
  const { hostname, port } = new URL(url)
  return `${hostname}:${port || 443}`
}

export class DockerRunner implements Runner {
  readonly #config: DockerConfig
  readonly #engine: Engine
  readonly #closed = new AbortController()
  readonly #locks = new Map<string, Promise<void>>()
  readonly #watches = new Map<string, Promise<void>>()
  /** By run and request, until the result is there. */
  readonly #publishing = new Map<string, Promise<PublishResult>>()
  /** How stages ended and who signed in. These never change, and reading them takes a log or a container. */
  readonly #ends = new Map<string, StageEnd>()
  readonly #signedIn = new Map<SignInId, AccountDetails | null>()
  #readyUntil = 0
  #checking: ReturnType<Runner['check']> | null = null
  /** When `prepare` may begin the next check. */
  #prepareFrom = 0

  private constructor(config: DockerConfig) {
    // Throws now if one makes no sense, and not in each gateway.
    rangesOf(config.blockedAddresses)
    this.#config = config
    this.#engine = new Engine(config.socketPath)
  }

  /** Takes over what an earlier runner left. Only one may be open for an installation. */
  static async open(config: DockerConfig) {
    const runner = new DockerRunner(config)
    const problem = await runner.#engineProblem()
    if (problem) throw new RunnerError('not_ready', problem)
    await runner.#recover()
    return runner
  }

  /** Lets go of the containers without ending them. */
  async close() {
    this.#closed.abort()
    await Promise.all(this.#watches.values())
  }

  /** Whoever asks while a check is under way gets the result of that one. */
  check() {
    this.#checking ??= this.#checkAll().finally(() => (this.#checking = null))
    return this.#checking
  }

  async prepare() {
    if (Date.now() >= Math.max(this.#readyUntil, this.#prepareFrom)) void this.check()
  }

  async #checkAll() {
    const problems = await this.#problems().catch((error: Error) => [`Docker does not work: ${error.message}`])
    this.#readyUntil = problems.length === 0 ? Date.now() + readyMs : 0
    this.#prepareFrom = Date.now() + prepareMs
    return { ready: problems.length === 0, problems }
  }

  async agents() {
    return installedAgents(this.#config)
  }

  async startSignIn(account: AccountId, method: SignInMethod, name: AgentName = 'claude') {
    parse(idSchema, account)
    const agent = agentIn(this.#config, parse(agentNameSchema, name))
    const program = signInProgram(agent, parse(signInMethodSchema, method))
    await this.#mustBeReady()
    return this.#lock(account, async () => {
      await this.#mustBeFree(account)
      await this.#removeSignIns(account)
      await ifThere(this.#engine.removeVolume(this.#noteName(`removed-${account}`)))
      const volume = this.#accountVolume(account)
      const { Labels } = await this.#engine.createVolume(volume, this.#labels('account', { [label.account]: account, [label.agent]: name }))
      // One that is there keeps its labels.
      mustBelongTo(Labels, name)
      await this.#prepare({ [volume]: { user: users.signIn, mode: '700' } })

      const id = randomUUID()
      const labels = { [label.account]: account, [label.signIn]: id }
      const cell = await this.#openCell(labels, [{ name: 'signIn', hosts: agent.hosts }])
      const container = await this.#inCell(cell, () =>
        this.#start('signIn', {
          program,
          labels: cell.labels,
          networks: { [cell.network]: {} },
          env: this.#proxy(cell, 'signIn'),
          volumes: { [agent.home]: { name: volume } },
          stdin: 'open',
        }),
      )
      this.#watchSignIn(container, cell.labels, Date.now())
      return id
    })
  }

  async signIn(id: SignInId): Promise<SignInStatus> {
    const container = await this.#signInContainer(id)
    const output = await this.#printed(container.Id)
    const state = await this.#signInState(container)
    if (state === 'waiting') return { state, output }

    // How the program ended does not say whether it had saved a sign-in by then.
    const account = await this.#signedInBy(id, container.Config.Labels[label.account])
    if (account === 'unknown') return { state: 'unknown', output }
    if (account) return { state: 'done', output, account: { ...account } }
    return { state: state === 'done' ? 'failed' : state, output }
  }

  async enterCode(id: SignInId, code: string) {
    parse(signInCodeSchema, code)
    const container = await this.#signInContainer(id)
    if ((await this.#signInState(container)) !== 'waiting') throw new RunnerError('conflict', 'This sign-in has ended.')
    await this.#write(container.Id, code)
  }

  async cancelSignIn(id: SignInId) {
    const container = await this.#signInContainer(id)
    if ((await this.#signInState(container)) === 'waiting') await this.#endSignIn(container.Id, container.Config.Labels, 'cancelled')
  }

  async account(account: AccountId) {
    parse(idSchema, account)
    return this.#lock(account, async () => {
      await this.#mustBeFree(account)
      return (await this.#hasVolume(this.#accountVolume(account))) ? this.#accountDetails(account) : null
    })
  }

  async removeAccount(account: AccountId) {
    parse(idSchema, account)
    return this.#lock(account, async () => {
      const mine = { [label.account]: account }
      if ((await this.#running({ ...mine, [label.kind]: 'agent' })).length > 0) {
        throw new RunnerError('conflict', 'A run is using this account.')
      }
      const volume = this.#accountVolume(account)
      if (!(await this.#hasVolume(volume))) return { output: '' }
      await this.#removeSignIns(account)
      const output = await this.#signOut(account)
      await this.#once('account', {
        program: { image: this.#config.gatewayImage, command: ['find', '/account', '-mindepth', '1', '-delete'] },
        labels: mine,
        volumes: { '/account': { name: volume } },
      })
      try {
        await this.#engine.removeVolume(volume)
      } catch (error) {
        if (!hasStatus(error, 409)) throw error
        // Runs that ended still hold the volume, now empty. The last one to be removed takes it along.
        await this.#note(`removed-${account}`, mine, true)
      }
      return { output }
    })
  }

  async startStage<S extends Stage>(run: RunId, stage: S, input: StageInput[S]) {
    parse(idSchema, run)
    parse(stageSchema, stage)
    // All of this comes before anything is created, so a refused call leaves nothing behind.
    const start =
      stage === 'fetch' ? this.#prepareFetch(run, parse(fetchInputSchema, input)) : this.#prepareWork(run, parse(workInputSchema, input))
    await this.#mustBeReady()
    await this.#lock(run, async () => {
      // Also for one that is not there: it may have been removed while this call was on its way.
      await this.#mustNotBeStopped(run)
      const isNew = !(await this.#hasVolume(this.#workVolume(run)))
      if (!isNew) {
        const { state } = await this.#stageStatus(run, stage)
        if (state === 'running') throw new RunnerError('conflict', `This run's ${stage} stage is already running.`)
        if (stage === 'work' && state === 'ended') throw new RunnerError('conflict', 'This run has already worked.')
        // Again right before each container starts, because getting there takes time.
        mustBeInTime(await this.#deadline(run))
      }
      await start(isNew)
    })
  }

  async requests(run: RunId) {
    await this.#mustExist(run)
    if (await this.#isStopped(run)) return []
    const answers = await this.#answers(run)
    return (await this.#asked(run)).filter(({ id }) => !answers.has(id))
  }

  async publish(run: RunId, request: RequestId, input: AllowedPush) {
    const allowed = parse(allowedPushSchema, input)
    parse(idSchema, request)
    await this.#mustExist(run)
    const key = `${run}/${request}`
    // Asking again while it is under way waits for the same one.
    let publishing = this.#publishing.get(key)
    if (!publishing) {
      publishing = this.#untilEnded(run, () => this.#publishStep(run, request, allowed)).finally(() => this.#publishing.delete(key))
      this.#publishing.set(key, publishing)
    }
    return publishing
  }

  async published(run: RunId, request: RequestId) {
    parse(idSchema, request)
    await this.#mustExist(run)
    // While that is under way, a check that has passed can still be followed by a push.
    await this.#publishing.get(`${run}/${request}`)?.catch(() => {})
    return this.#untilEnded(run, async () => {
      await this.#askOf(run, request)
      const push = await this.#pushOf(request)
      if (push) return push
      for (const { Id, State } of await this.#containers({ [label.kind]: 'check', [label.request]: request })) {
        if (State === 'running') return { wait: Id }
        const checked = State === 'created' ? null : await this.#checked(Id)
        if (checked?.result === 'refused') return { ended: checked }
      }
      return { ended: null }
    })
  }

  async answer(run: RunId, request: RequestId, input: Answer) {
    const answer = parse(answerSchema, input)
    parse(idSchema, request)
    await this.#mustExist(run)
    if (!(await this.#asked(run)).some(({ id }) => id === request)) throw new RunnerError('not_found', 'No such request.')
    const first = await this.#note(`answer-${request}`, { [label.run]: run, [label.request]: request }, answer)
    const [gateway] = await this.#running({ [label.kind]: 'gateway', [label.run]: run, [label.request]: 'taken' })
    if (gateway) await this.#deliver(gateway.Id, { ...first, id: request })
  }

  async status(run: RunId): Promise<RunStatus> {
    await this.#mustExist(run)
    const [fetch, work] = await Promise.all([this.#stageStatus(run, 'fetch'), this.#stageStatus(run, 'work')])
    return { fetch, work }
  }

  async *events(run: RunId, after: Cursor, { follow = true }: { follow?: boolean } = {}): AsyncGenerator<RunnerEvent> {
    parse(cursorSchema, after)
    await this.#mustExist(run)
    const isRunning = async () => {
      if (this.#closed.signal.aborted || !(await this.#hasVolume(this.#workVolume(run)))) return false
      const { fetch, work } = await this.status(run)
      return fetch.state === 'running' || work.state === 'running'
    }
    while (true) {
      const agent = await this.#latest(run, 'agent')
      if (agent) {
        let cursor = 0
        const read = readerFor(this.#config, agent.Config.Labels)
        for await (const line of this.#engine.logs(agent.Id, { follow, signal: this.#closed.signal })) {
          if (line.stream !== 'stdout' || line.text === null) continue
          for (const output of read(line.text)) {
            if ('event' in output && ++cursor > after) yield { cursor, at: line.at, ...cut(output.event) }
          }
        }
        // It was seen to have ended before its output was read, or that was followed to its end.
        if ((follow || !agent.State.Running) && !this.#closed.signal.aborted) {
          const { at, events } = await this.#changes(run, agent.Config.Labels[label.cell])
          for (const event of events) if (++cursor > after) yield { cursor, at, ...cut(event) }
        }
        while (follow && (await isRunning())) await sleep(200)
        return
      }
      if (!follow || !(await isRunning())) return
      await sleep(200)
    }
  }

  async stop(run: RunId) {
    parse(idSchema, run)
    // Under the lock, so that whatever was just starting is seen here and nothing starts after it. The
    // note is also left for a run that is not there, because its first start may still be on its way.
    const running = await this.#lock(run, async () => {
      const mine = { [label.run]: run }
      await this.#note(stopKey(run), mine, true)
      return [
        ...(await this.#running({ ...mine, [label.kind]: 'agent' })),
        ...(await this.#running({ ...mine, [label.kind]: 'fetch' })),
        ...(await this.#running({ ...mine, [label.kind]: 'check' })),
      ]
    })
    await Promise.all(
      running.map(({ Id, Labels }) =>
        // Nothing would be done with what a check still found out.
        Labels[label.kind] === 'check' ? ifThere(this.#engine.stopContainer(Id, 'SIGKILL', 0)) : this.#endStage(Id, Labels, { outcome: 'stopped' }),
      ),
    )
  }

  async remove(run: RunId) {
    await this.stop(run)
    await this.#lock(run, async () => {
      const mine = { [label.run]: run }
      const containers = await this.#containers(mine)
      const networks = await this.#engine.networks(this.#own(mine))
      for (const cell of new Set([...containers, ...networks].flatMap(({ Labels }) => Labels[label.cell] ?? []))) await this.#removeCell(cell)
      for (const { Id } of await this.#containers(mine)) await ifThere(this.#engine.removeContainer(Id))
      for (const account of new Set(containers.flatMap(({ Labels }) => Labels[label.account] ?? []))) {
        const note = this.#noteName(`removed-${account}`)
        if (!(await this.#hasVolume(note))) continue
        await ifThere(this.#engine.removeVolume(this.#accountVolume(account)))
        if (!(await this.#hasVolume(this.#accountVolume(account)))) await ifThere(this.#engine.removeVolume(note))
      }
      // The working files go last: as long as they are there, the run is listed and can be removed again.
      const last = this.#workVolume(run)
      // That it was stopped is never forgotten. A start that was held up somewhere, for however long,
      // would otherwise be taken for a new run with all its time ahead.
      const stopped = this.#noteName(stopKey(run))
      for (const { Name } of await this.#engine.volumes(this.#own(mine))) {
        if (Name !== last && Name !== stopped) await ifThere(this.#engine.removeVolume(Name))
      }
      await ifThere(this.#engine.removeVolume(last))
    })
  }

  async list() {
    const volumes = await this.#engine.volumes(this.#own({ [label.kind]: 'work' }))
    return volumes.flatMap(({ Labels }) => Labels?.[label.run] ?? [])
  }

  // Stages

  #prepareFetch(run: RunId, input: FetchInput) {
    return (isNew: boolean) =>
      this.#newRun(run, isNew, async () => {
        const labels = { [label.run]: run }
        const deadline = await this.#deadline(run)
        const old = await this.#containers({ ...labels, [label.kind]: 'fetch' })
        const cell = await this.#openCell(labels, [{ name: 'fetch', hosts: [hostOf(input.url)] }])
        const container = await this.#inCell(cell, () =>
          this.#start(
            'fetch',
            {
              program: this.#config.programs.fetch,
              labels: cell.labels,
              networks: { [cell.network]: {} },
              env: { ...this.#proxy(cell, 'fetch'), MAX_BYTES: String(this.#config.maxRepositoryBytes) },
              volumes: { '/clean': { name: this.#cleanVolume(run) } },
              maxFileBytes: this.#config.maxRepositoryBytes,
              stdin: 'once',
              deadline,
            },
            input,
          ),
        )
        this.#watchFetch(container, cell.labels)
        for (const { Id } of old) await ifThere(this.#engine.removeContainer(Id))
      })
  }

  #prepareWork(run: RunId, input: WorkInput) {
    const { account } = input
    return (isNew: boolean) =>
      this.#lock(account, async () => {
        await this.#mustBeFree(account)
        const volume = this.#accountVolume(account)
        const details = (await this.#hasVolume(volume)) && (await this.#accountDetails(account))
        if (!details) throw new RunnerError('not_found', 'This account is not signed in.')
        if (details.expiresAt && Date.parse(details.expiresAt) < (isNew ? Date.now() + this.#config.limits.totalMs : await this.#deadline(run))) {
          throw new RunnerError('expires_soon', 'This sign-in ends before the run could be over.')
        }
        // Also before, in case an earlier run could not be cleared up after.
        await this.#clearAccount(account)
        await this.#newRun(run, isNew, () => this.#work(run, input))
      })
  }

  async #work(run: RunId, { account, prompt, model, publish, issue, canOpen, readOnly }: WorkInput) {
    const { programs, resources, limits } = this.#config
    const name = await this.#agentOf(account)
    const program = agentIn(this.#config, name)
    const commandLimit = { COMMAND_SECONDS: String(Math.max(1, Math.floor((limits.silenceMs * 0.9) / 1000))) }
    // The request label tells this gateway from those that take no requests.
    const labels = { [label.run]: run }
    const deadline = await this.#deadline(run)
    const cell = await this.#openCell(
      labels,
      [
        { name: 'agent', hosts: program.hosts },
        { ...toolsAccess(this.#config), dropBox: true },
      ],
      { [label.request]: 'taken' },
      { '/drop': { name: this.#dropVolume(run) } },
    )
    const container = await this.#inCell(cell, async () => {
      const token = randomBytes(24).toString('hex')
      await this.#start('tools', {
        program: programs.tools,
        labels: cell.labels,
        networks: { [cell.network]: { Aliases: ['tools'] } },
        env: {
          ...this.#proxy(cell, 'tools'),
          ...commandLimit,
          DROP_BOX: `http://tools:${cell.passwords.tools}@gateway:8080`,
          ...(publish && { BRANCH_PREFIX: publish.prefix, COMMITTER_EMAIL: publish.committerEmail }),
          ...(issue && { ISSUE_TOOLS: '1' }),
          ...(canOpen && { CAN_OPEN: '1' }),
          ...(readOnly && { READ_ONLY: '1' }),
          ...(!program.seesFiles && { NO_FILE_TOOLS: '1' }),
          // Repository code can read this, so it only gets what is needed to check the token.
          TOOLS_TOKEN_SHA256: createHash('sha256').update(token).digest('hex'),
        },
        volumes: { '/work': { name: this.#workVolume(run) }, '/clean': { name: this.#cleanVolume(run), readOnly: true } },
        resources: resources.tools,
        deadline,
      })
      // If the container is gone later, this still says that the run has worked.
      const began = `began-${run}`
      await this.#note(began, labels, new Date().toISOString())
      try {
        return await this.#start(
          'agent',
          {
            program: program.programs.agent,
            labels: { ...cell.labels, [label.account]: account, [label.agent]: name },
            networks: { [cell.network]: {} },
            env: { ...this.#proxy(cell, 'agent'), ...commandLimit, TOOLS_TOKEN: token },
            volumes: { ...(program.seesFiles && { '/work': { name: this.#workVolume(run) } }), [program.home]: { name: this.#accountVolume(account) } },
            resources: resources.agent,
            stdin: 'once',
            deadline,
          },
          { prompt, turns: limits.turns, ...(model && { model }), ...(readOnly && { readOnly }) },
        )
      } catch (error) {
        await ifThere(this.#engine.removeVolume(this.#noteName(began)))
        throw error
      }
    })
    this.#watchWork(container, { ...cell.labels, [label.account]: account })
  }

  /** Creates the run's volumes first if needed, and takes them away again if the start fails. */
  async #newRun(run: RunId, isNew: boolean, start: () => Promise<void>) {
    if (!isNew) return start()
    const work = this.#workVolume(run)
    const clean = this.#cleanVolume(run)
    const drop = this.#dropVolume(run)
    const checked = this.#checkedVolume(run)
    try {
      // With when the run began, because all its stages share one limit. See `#deadline`.
      await this.#engine.createVolume(work, this.#labels('work', { [label.run]: run, [label.value]: new Date().toISOString() }))
      await this.#engine.createVolume(clean, this.#labels('clean', { [label.run]: run }))
      await this.#engine.createVolume(drop, this.#labels('drop', { [label.run]: run }))
      await this.#engine.createVolume(checked, this.#labels('checked', { [label.run]: run }))
      // Each belongs to the one that writes to it. All others can only read it.
      await this.#prepare({
        [work]: { user: users.tools, mode: '2775' },
        [clean]: { user: users.fetch, mode: '755' },
        [drop]: { user: users.gateway, mode: '755' },
        [checked]: { user: users.check, mode: '755' },
      })
      await start()
    } catch (error) {
      for (const name of [clean, drop, checked]) await ifThere(this.#engine.removeVolume(name))
      await ifThere(this.#engine.removeVolume(work))
      throw error
    }
  }

  // Publishing

  /**
   * Takes one step after the other, and waits in between without the lock, so that a stop gets through.
   * What is next is read from the containers each time, so a restarted runner goes on in the same way.
   */
  async #untilEnded<T extends PublishResult | null>(run: RunId, next: () => Promise<{ wait: string } | { ended: T }>): Promise<T> {
    while (true) {
      const step = await this.#lock(run, next)
      if ('ended' in step) return step.ended
      await (this.#watches.get(step.wait) ?? this.#engine.wait(step.wait, this.#closed.signal))
      // The container may still be running, so nothing can be said about it.
      if (this.#closed.signal.aborted) throw new RunnerError('not_ready', 'The runner is closing.')
    }
  }

  async #askOf(run: RunId, request: RequestId) {
    const ask = (await this.#asked(run)).find(({ id }) => id === request)
    if (!ask) throw new RunnerError('not_found', 'No such request.')
    return ask
  }

  async #publishStep(run: RunId, request: RequestId, allowed: AllowedPush): Promise<PublishStep> {
    const ask = await this.#askOf(run, request)
    const push = await this.#pushOf(request)
    if (push) return push

    const { url: _url, token: _token, ...rules } = allowed
    // A check only counts for the rules it went by. After a restart they can be others.
    const hash = createHash('sha256').update(JSON.stringify(rules)).digest('hex')
    let commits: string[] | null = null
    for (const { Id, State, Labels } of await this.#containers({ [label.kind]: 'check', [label.request]: request })) {
      if (State === 'running') return { wait: Id }
      const checked = State === 'created' ? null : await this.#checked(Id)
      if (checked?.result === 'refused') return { ended: checked }
      if (checked && Labels[label.rules] === hash) commits = checked.commits
      else await ifThere(this.#engine.removeContainer(Id))
    }

    await this.#mustNotBeStopped(run)
    if (ask.kind !== 'publish') throw new RunnerError('invalid', 'The agent did not ask to publish.')
    if ((await this.#answers(run)).has(request)) throw new RunnerError('conflict', 'This request was already answered.')
    const asked = new Map(ask.branches.map((branch) => [branch.name, branch.commit]))
    if (allowed.repository !== ask.repository || allowed.branches.some(({ name, commit }) => asked.get(name) !== commit)) {
      throw new RunnerError('invalid', 'This allows something the agent did not ask for.')
    }
    for (const kind of ['check', 'push']) {
      if ((await this.#running({ [label.kind]: kind, [label.run]: run })).length > 0) {
        throw new RunnerError('conflict', 'This run is already publishing.')
      }
    }
    return { wait: commits ? await this.#push(run, request, allowed, commits) : await this.#check(run, request, rules, hash) }
  }

  /** Null if no push was ever begun for this request. */
  async #pushOf(request: RequestId): Promise<PublishStep | null> {
    // The container stays until the run is removed, and its name exists only once. That is what makes a
    // second push impossible. The note says so if someone else has taken the container away.
    const [push] = await this.#containers({ [label.kind]: 'push', [label.request]: request })
    if (!push) return (await this.#hasVolume(this.#noteName(pushKey(request)))) ? { ended: { result: 'unknown' } } : null
    if (push.State === 'running') return { wait: push.Id }
    if (push.State !== 'created') return { ended: (await this.#result(push.Id, pushResult)) ?? { result: 'unknown' } }
    // It never got its token.
    await this.#removeCell(push.Labels[label.cell])
    await ifThere(this.#engine.removeVolume(this.#noteName(pushKey(request))))
    return null
  }

  /** What a check that has ended found. Nothing has been sent by then, so without a clear yes it is a no. */
  async #checked(id: string): Promise<z.infer<typeof checkResult>> {
    const { ExitCode, OOMKilled } = (await this.#engine.container(id)).State
    const result = ExitCode === 0 ? await this.#result(id, checkResult) : null
    if (result) return result
    if (OOMKilled) return { result: 'refused', reason: 'Checking these commits needs too much memory. Publish less at once.' }
    return { result: 'refused', reason: 'The commits could not be checked, or that took too long. Publish less at once.' }
  }

  async #check(run: RunId, request: RequestId, rules: Omit<AllowedPush, 'url' | 'token'>, hash: string) {
    const container = await this.#start(
      'check',
      {
        name: `check-${request}`,
        program: this.#config.programs.check,
        labels: { [label.run]: run, [label.request]: request, [label.rules]: hash },
        volumes: {
          '/clean': { name: this.#cleanVolume(run), readOnly: true },
          '/drop': { name: this.#dropVolume(run), readOnly: true },
          '/checked': { name: this.#checkedVolume(run) },
        },
        stdin: 'once',
        ...withTmp(checkTmp),
      },
      { request, rules },
    )
    this.#watchPublishing(container, null, Date.now() + this.#config.checkMs)
    return container
  }

  async #push(run: RunId, request: RequestId, allowed: AllowedPush, commits: string[]) {
    const labels = { [label.run]: run }
    const cell = await this.#openCell(labels, [{ name: 'push', hosts: [hostOf(allowed.url)] }])
    const container = await this.#inCell(cell, async () => {
      await this.#note(pushKey(request), labels, true)
      try {
        return await this.#start(
          'push',
          {
            name: `push-${request}`,
            program: this.#config.programs.push,
            labels: { ...cell.labels, [label.request]: request },
            networks: { [cell.network]: {} },
            env: this.#proxy(cell, 'push'),
            volumes: {
              '/clean': { name: this.#cleanVolume(run), readOnly: true },
              '/checked': { name: this.#checkedVolume(run), readOnly: true },
            },
            stdin: 'once',
            ...withTmp(pushTmp),
          },
          { request, allowed, commits },
        )
      } catch (error) {
        // It did not get its input, and so has done nothing.
        await ifThere(this.#engine.removeVolume(this.#noteName(pushKey(request))))
        throw error
      }
    })
    this.#watchPublishing(container, cell.id, Date.now() + this.#config.pushMs)
    return container
  }

  /** When the whole run has to be over. Kept with the working files, so it outlasts containers and this runner. */
  async #deadline(run: RunId) {
    const { Labels } = await this.#engine.volume(this.#workVolume(run))
    const began = Date.parse(Labels?.[label.value] ?? '')
    // Without a time there would be no limit at all.
    return Number.isNaN(began) ? 0 : began + this.#config.limits.totalMs
  }

  async #stageStatus(run: RunId, stage: Stage): Promise<StageStatus> {
    const container = await this.#latest(run, stage === 'work' ? 'agent' : 'fetch')
    if (!container) {
      const at = stage === 'work' && (await this.#readNote<string>(`began-${run}`))
      if (!at) return { state: 'not_started' }
      const end: StageEnd = { outcome: 'failed', reason: 'lost', message: 'The container is gone.' }
      return { state: 'ended', startedAt: at, endedAt: at, end }
    }
    const startedAt = iso(container.State.StartedAt)
    if (container.State.Running) return { state: 'running', startedAt }
    let end = this.#ends.get(container.Id)
    if (!end) {
      end = await this.#stageEnd(container, stage)
      this.#ends.set(container.Id, end)
    }
    return { state: 'ended', startedAt, endedAt: iso(container.State.FinishedAt), end }
  }

  async #stageEnd({ Id, State, Config }: Container, stage: Stage): Promise<StageEnd> {
    const noted = await this.#readNote<StageEnd>(`end-${Id}`)
    if (noted) return noted
    if (stage === 'fetch') {
      const result = await this.#result(Id, fetchResult)
      if (result?.ok && State.ExitCode === 0) return { outcome: 'done' }
      if (result?.ok === false) return { outcome: 'failed', reason: 'error', message: cutText(result.message) }
    } else {
      let end: StageEnd | null = null
      const read = readerFor(this.#config, Config.Labels)
      for await (const line of this.#engine.logs(Id)) {
        if (line.stream !== 'stdout' || line.text === null) continue
        for (const output of read(line.text)) if ('end' in output) end = output.end
      }
      if (end) return end
      if (State.ExitCode === 0) return { outcome: 'done' }
    }
    if (State.OOMKilled) return { outcome: 'failed', reason: 'error', message: 'The container ran out of memory.' }
    // Killed, but not by this runner. 255 is what Docker says after the host restarted.
    if ([137, 143, 255].includes(State.ExitCode)) {
      return { outcome: 'failed', reason: 'lost', message: 'The container was ended from outside.' }
    }
    return { outcome: 'failed', reason: 'error', message: `The container ended with code ${State.ExitCode}.` }
  }

  async #endStage(id: string, labels: Labels, end: StageEnd, atOnce = labels[label.kind] !== 'agent') {
    await this.#note(`end-${id}`, { [label.run]: labels[label.run] }, end)
    // The agent gets a moment to finish. Fetching has nothing worth keeping.
    if (!atOnce) await ifThere(this.#engine.stopContainer(id, 'SIGINT', 10))
    else await ifThere(this.#engine.stopContainer(id, 'SIGKILL', 0))
    await this.#closeCell(labels[label.cell])
  }

  /**
   * What the work changed, as the last events of the run. Listed once, by a container that stays until
   * the run is removed, so that a later reading gives the same.
   */
  #changes(run: RunId, cell: string): Promise<{ at: string; events: RunnerEventBody[] }> {
    return this.#lock(run, async () => {
      if (!(await this.#hasVolume(this.#workVolume(run)))) return { at: new Date().toISOString(), events: [] }
      const labels = { [label.run]: run }
      const all = await this.#containers({ ...labels, [label.kind]: 'changes' })
      const found = all.find(({ State }) => State !== 'created')
      // One that never started would be in the way of the next.
      if (!found) for (const { Id } of all) await ifThere(this.#engine.removeContainer(Id))
      // Repository code must be gone first, or it could go on changing files.
      if (!found) await this.#closeCell(cell)
      const id =
        found?.Id ??
        (await this.#start('changes', {
          name: `changes-${run}`,
          program: this.#config.programs.changes,
          labels,
          volumes: {
            '/work': { name: this.#workVolume(run), readOnly: true },
            '/clean': { name: this.#cleanVolume(run), readOnly: true },
          },
        }))
      await this.#engine.wait(id, AbortSignal.timeout(changesMs)).catch(() => ifThere(this.#engine.stopContainer(id, 'SIGKILL', 0)))
      const result = await this.#result(id, changesResult)
      const events: RunnerEventBody[] = result
        ? result.filter(({ total }) => total > 0).map((one) => ({ kind: 'files', ...one }))
        : [{ kind: 'message', text: 'The changed files could not be listed.' }]
      return { at: iso((await this.#engine.container(id)).State.FinishedAt), events }
    })
  }

  // Requests of the agent

  /** All that the agent ever asked for and that made sense, oldest first. */
  async #asked(run: RunId): Promise<AgentRequest[]> {
    const requests: AgentRequest[] = []
    for (const { Id } of await this.#containers({ [label.kind]: 'gateway', [label.run]: run, [label.request]: 'taken' })) {
      for await (const line of this.#engine.logs(Id)) {
        const request = readRequest(line.text)
        if (request?.ask) requests.push({ ...request.ask, id: request.id })
      }
    }
    return requests
  }

  async #answers(run: RunId) {
    const notes = await this.#engine.volumes(this.#own({ [label.kind]: 'note', [label.run]: run }))
    return new Map(
      notes.flatMap(({ Labels }) =>
        Labels?.[label.request] ? [[Labels[label.request], JSON.parse(Labels[label.value]) as Answer] as const] : [],
      ),
    )
  }

  async #deliver(gateway: string, answer: GatewayAnswer) {
    await ifThere(this.#write(gateway, JSON.stringify(answer)))
  }

  /** Turns down what makes no sense, so that it never reaches the API. */
  async #turnDownMalformed(gateway: string, signal: AbortSignal) {
    for await (const line of this.#engine.logs(gateway, { follow: true, signal })) {
      const request = readRequest(line.text)
      if (request && !request.ask) await this.#deliver(gateway, { id: request.id, ok: false, message: 'The request was malformed.' })
    }
  }

  // Watching over containers

  /** Repeats after an error, because the limits must hold also while Docker has a bad moment. */
  #watch(id: string, cell: string | null, work: (signal: AbortSignal) => Promise<void>) {
    const closeCell = async () => {
      if (cell) await this.#closeCell(cell)
    }
    const watching = (async () => {
      while (!this.#closed.signal.aborted) {
        const round = new AbortController()
        try {
          await work(AbortSignal.any([this.#closed.signal, round.signal]))
          if (!this.#closed.signal.aborted) await closeCell()
          return
        } catch (error) {
          if (hasStatus(error, 404)) return await closeCell().catch(() => {})
          await sleep(1000, null, { signal: this.#closed.signal }).catch(() => {})
        } finally {
          round.abort()
        }
      }
    })().finally(() => this.#watches.delete(id))
    this.#watches.set(id, watching)
  }

  /** Until the container ends, or a deadline passes, which can move in the meantime. */
  async #wait(over: Promise<unknown>, deadline: () => number, signal: AbortSignal): Promise<'over' | 'late'> {
    const ended = over.then(() => true)
    ended.catch(() => {})
    while (true) {
      const left = deadline() - Date.now()
      if (left <= 0) return 'late'
      if (await Promise.race([ended, sleep(Math.min(left, 60_000), false, { signal })])) return 'over'
    }
  }

  #watchSignIn(id: string, labels: Labels, startedAt: number) {
    this.#watch(id, labels[label.cell], async (signal) => {
      const ends = (async () => {
        const output = this.#engine.entries(id, { follow: true, signal })
        const tooMuch = await printsTooMuch(output, { bytes: maxSignInBytes, lineBytes: maxSignInBytes })
        if (tooMuch) return this.#endSignIn(id, labels, 'failed', true)
        await this.#engine.wait(id, signal)
      })()
      const how = await this.#wait(ends, () => startedAt + this.#config.limits.signInMs, signal)
      if (how === 'late') await this.#endSignIn(id, labels, 'timed_out')
    })
  }

  #watchFetch(id: string, labels: Labels) {
    const end = (how: StageEnd) => this.#endStage(id, { ...labels, [label.kind]: 'fetch' }, how)
    this.#watch(id, labels[label.cell], async (signal) => {
      const total = await this.#deadline(labels[label.run])
      const ends = (async () => {
        const output = this.#engine.entries(id, { follow: true, signal })
        const tooMuch = await printsTooMuch(output, { bytes: maxFetchOutput, lineBytes: maxFetchOutput })
        if (tooMuch) return end({ outcome: 'failed', reason: 'error', message: 'The code host sent too many messages.' })
        await this.#engine.wait(id, signal)
      })()
      const how = await this.#wait(ends, () => total, signal)
      if (how === 'late' && (await this.#isRunning(id))) await end({ outcome: 'timed_out', limit: 'total' })
    })
  }

  /** For a check, which has no cell, or a push. */
  #watchPublishing(id: string, cell: string | null, deadline: number) {
    this.#watch(id, cell, async (signal) => {
      const how = await this.#wait(this.#engine.wait(id, signal), () => deadline, signal)
      // Without a result a check counts as a refusal, and a push as unknown.
      if (how === 'late') await ifThere(this.#engine.stopContainer(id, 'SIGKILL', 0))
    })
  }

  #watchWork(id: string, labels: Labels) {
    const { limits, maxOutputBytes } = this.#config
    const end = (how: StageEnd, atOnce = false) => this.#endStage(id, { ...labels, [label.kind]: 'agent' }, how, atOnce)
    const limit = async (signal: AbortSignal) => {
      const total = await this.#deadline(labels[label.run])
      const others = await this.#containers({ [label.cell]: labels[label.cell] })
      const gateway = others.find(({ Labels }) => Labels[label.kind] === 'gateway')
      const tools = others.find(({ Labels }) => Labels[label.kind] === 'tools')
      let last = Date.now()
      const agentEnds = (async () => {
        const output = this.#engine.entries(id, { follow: true, signal })
        const tooMuch = await printsTooMuch(output, { bytes: maxOutputBytes, lineBytes: maxLineBytes }, () => {
          last = Date.now()
        })
        // At once, or it could go on printing while it is asked to finish.
        if (tooMuch) return end({ outcome: 'failed', reason: 'error', message: 'The agent printed too much.' }, true)
        await this.#engine.wait(id, signal)
      })()
      const othersEnd = (async () => {
        if (gateway && tools) {
          if (!(await this.#isRunning(gateway.Id)) || !(await this.#isRunning(tools.Id))) return
          // Answers that an earlier runner could not pass on.
          for (const [request, answer] of await this.#answers(labels[label.run])) {
            await this.#deliver(gateway.Id, { ...answer, id: request })
          }
          await Promise.race([
            this.#turnDownMalformed(gateway.Id, signal),
            this.#engine.wait(gateway.Id, signal),
            this.#engine.wait(tools.Id, signal),
          ])
        }
      })()
      const deadline = () => Math.min(total, last + limits.silenceMs)
      const how = await this.#wait(Promise.race([agentEnds, othersEnd]), deadline, signal)
      if (!(await this.#isRunning(id)) || signal.aborted) return
      if (how === 'late') {
        await end({ outcome: 'timed_out', limit: Date.now() >= total ? 'total' : 'silence' })
      } else {
        await end({ outcome: 'failed', reason: 'error', message: 'The container that runs commands has ended.' })
      }
    }
    this.#watch(id, labels[label.cell], async (signal) => {
      // It may have ended while there was no runner, or before an error made this start again.
      if (await this.#isRunning(id)) await limit(signal)
      if (signal.aborted) return
      await this.#closeCell(labels[label.cell])
      await this.#clearAfter(labels[label.account])
    })
  }

  async #recover() {
    const containers = await this.#containers({})
    const cells = new Set<string>()
    const { checkMs, pushMs } = this.#config
    for (const { Id, State, Labels } of containers) {
      const kind = Labels[label.kind] as Kind
      if (kind === 'check' && State === 'running') {
        this.#watchPublishing(Id, null, Date.parse((await this.#engine.container(Id)).State.StartedAt) + checkMs)
      }
      // It never got its token, and is taken away below.
      if (kind === 'push' && State === 'created') await ifThere(this.#engine.removeVolume(this.#noteName(pushKey(Labels[label.request]))))
      if (!mainKinds.includes(kind)) {
        // Nobody waits for these any more.
        if (['prepare', 'probe', 'account', 'signOut', 'clear'].includes(kind)) await ifThere(this.#engine.removeContainer(Id))
        continue
      }
      if (State === 'created') continue
      cells.add(Labels[label.cell])
      const startedAt = Date.parse((await this.#engine.container(Id)).State.StartedAt)
      // A container that has ended is seen as such at once, and the rest of its cell is taken away.
      if (kind === 'signIn') this.#watchSignIn(Id, Labels, startedAt)
      if (kind === 'fetch') this.#watchFetch(Id, Labels)
      if (kind === 'push') this.#watchPublishing(Id, Labels[label.cell], startedAt + pushMs)
      if (kind === 'agent') this.#watchWork(Id, Labels)
    }
    // What was being set up when the runner stopped. Nothing in there has started its work.
    const known = [...containers, ...(await this.#engine.networks(this.#own({})))].flatMap(({ Labels }) => Labels[label.cell] ?? [])
    for (const cell of new Set(known)) if (!cells.has(cell)) await this.#removeCell(cell)
  }

  // Accounts

  /** Asks the program once the attempt is really over, and remembers only an answer. */
  async #signedInBy(id: SignInId, account: AccountId): Promise<AccountDetails | null | 'unknown'> {
    // Under the lock, because an attempt that is being ended can still save a sign-in until its container is gone.
    return this.#lock(account, async () => {
      const known = this.#signedIn.get(id)
      if (known !== undefined) return known
      if ((await this.#signInContainer(id)).State.Running) return 'unknown'
      try {
        const details = await this.#accountDetails(account)
        this.#signedIn.set(id, details)
        return details
      } catch (error) {
        console.error('Could not check whether a sign-in succeeded:', error instanceof Error ? error.message : 'unknown error')
        return 'unknown'
      }
    })
  }

  /** Null only if the program says that nobody is signed in. Throws if it cannot be asked. */
  async #accountDetails(account: AccountId): Promise<AccountDetails | null> {
    const agent = agentIn(this.#config, await this.#agentOf(account))
    const id = await this.#once('account', {
      program: agent.programs.account,
      labels: { [label.account]: account },
      volumes: { [agent.home]: { name: this.#accountVolume(account) } },
      keep: true,
    })
    const result = await this.#result(id, accountResult)
    await ifThere(this.#engine.removeContainer(id))
    if (!result) throw new Error('The account container did not say whether anyone is signed in.')
    return result.signedIn ? { kind: result.kind, expiresAt: result.expiresAt } : null
  }

  /** The program keeps records and settings beside the sign-in. One run must not leave them for the next. */
  async #clearAccount(account: AccountId) {
    const agent = this.#config.agents[await this.#agentOf(account)]
    // Taken away by the operator since. Nothing can use the account until it is back.
    if (!agent) return
    await this.#once('clear', {
      program: agent.programs.clear,
      labels: { [label.account]: account },
      volumes: { [agent.home]: { name: this.#accountVolume(account) } },
    })
  }

  #clearAfter(account: AccountId) {
    return this.#lock(account, async () => {
      if (!(await this.#hasVolume(this.#accountVolume(account)))) return
      // If something else has begun, that is not to be disturbed, and the next run clears up first.
      const busy = (await this.#running({ [label.account]: account })).some(({ Labels }) => ['agent', 'signIn'].includes(Labels[label.kind]))
      if (!busy) await this.#clearAccount(account)
    })
  }

  /** Two containers renewing the same sign-in is untested, so an account does one thing at a time. */
  async #mustBeFree(account: AccountId) {
    const running = await this.#running({ [label.account]: account })
    if (running.some(({ Labels }) => Labels[label.kind] === 'agent')) throw new RunnerError('conflict', 'A run is using this account.')
    if (running.some(({ Labels }) => Labels[label.kind] === 'signIn')) {
      throw new RunnerError('conflict', 'Someone is signing in to this account.')
    }
  }

  async #signInContainer(id: SignInId) {
    parse(idSchema, id)
    const [found] = await this.#containers({ [label.kind]: 'signIn', [label.signIn]: id })
    if (!found) throw new RunnerError('not_found', 'No such sign-in.')
    return this.#engine.container(found.Id)
  }

  async #signInState({ Id, State }: Container) {
    const noted = await this.#readNote<SignInEnd>(`end-${Id}`)
    if (noted) return noted
    if (State.Running) return 'waiting'
    return State.ExitCode === 0 ? 'done' : 'failed'
  }

  async #removeSignIns(account: AccountId) {
    for (const { Id, Labels } of await this.#containers({ [label.kind]: 'signIn', [label.account]: account })) {
      // First, because if what follows fails halfway, the container that leads here can be gone already.
      this.#signedIn.delete(Labels[label.signIn])
      await this.#removeCell(Labels[label.cell])
      await ifThere(this.#engine.removeVolume(this.#noteName(`end-${Id}`)))
    }
  }

  async #endSignIn(id: string, labels: Labels, end: SignInEnd, atOnce = false) {
    const account = labels[label.account]
    // The note shows the end at once. Whoever then wants the account waits here until it is free.
    await this.#lock(account, async () => {
      await this.#note(`end-${id}`, { [label.account]: account }, end)
      if (atOnce) await ifThere(this.#engine.stopContainer(id, 'SIGKILL', 0))
      else await ifThere(this.#engine.stopContainer(id, 'SIGINT', 2))
    })
    await this.#closeCell(labels[label.cell])
  }

  /**
   * Lets the program end its own sign-in, which it can also report to its maker. Whatever goes wrong
   * must not keep the volume from being deleted afterwards, so nothing is thrown.
   */
  async #signOut(account: AccountId) {
    let cell: Cell | undefined
    const name = await this.#agentOf(account)
    try {
      const agent = agentIn(this.#config, name)
      cell = await this.#openCell({ [label.account]: account }, [{ name: 'signOut', hosts: agent.hosts }])
      const id = await this.#start('signOut', {
        program: agent.programs.signOut,
        labels: cell.labels,
        networks: { [cell.network]: {} },
        env: this.#proxy(cell, 'signOut'),
        volumes: { [agent.home]: { name: this.#accountVolume(account) } },
      })
      // Returns when it ends, when the time is up or when it prints too much. It is removed in any case.
      const output = this.#engine.entries(id, { follow: true, signal: AbortSignal.timeout(signOutMs) })
      await printsTooMuch(output, { bytes: maxSignInBytes, lineBytes: maxSignInBytes })
      return await this.#printed(id)
    } catch {
      return `${agentTitles[name]} could not sign out by itself.`
    } finally {
      if (cell) await this.#removeCell(cell.id).catch(() => {})
    }
  }

  /** The end of what a sign-in or sign-out printed. */
  async #printed(id: string) {
    let lines = ''
    for await (const { text } of this.#engine.logs(id)) {
      if (text !== null) lines = `${lines}${text}\n`.slice(-maxSignInText - 1)
    }
    return withoutColors(lines.slice(0, -1))
  }

  // Cells and containers

  async #openCell(
    owner: Labels,
    grants: Access[],
    gatewayLabels: Labels = {},
    gatewayVolumes: CreateOptions['volumes'] = {},
  ): Promise<Cell> {
    const { gatewayImage } = this.#config
    const id = randomUUID()
    const labels = { ...owner, [label.cell]: id }
    const network = `${this.#config.name}-${id}`
    const passwords = newPasswords(grants)
    const config = gatewayConfig(this.#config, grants, passwords)
    const cell: Cell = { id, network, gateway: '', labels, passwords }
    return this.#inCell(cell, async () => {
      const outer = await this.#outerNetwork()
      await this.#engine.createNetwork(network, {
        Internal: true,
        EnableIPv6: false,
        // An internal network can normally still reach the host. An isolated one cannot.
        Options: { 'com.docker.network.bridge.gateway_mode_ipv4': 'isolated' },
        Labels: this.#labels('network', labels),
      })
      cell.gateway = await this.#start('gateway', {
        program: { image: gatewayImage, command: ['node', '/app/gateway.ts'] },
        labels: { ...labels, ...gatewayLabels },
        networks: { [outer]: {}, [network]: { Aliases: ['gateway'] } },
        env: { GATEWAY: JSON.stringify(config) },
        volumes: gatewayVolumes,
        stdin: 'open',
      })
      for await (const line of this.#engine.logs(cell.gateway, { follow: true, signal: AbortSignal.timeout(30_000) })) {
        if (line.stream === 'stdout' && line.text !== null && 'ready' in (JSON.parse(line.text) as GatewayLine)) return cell
      }
      throw new Error('The gateway did not start.')
    })
  }

  /** Takes the whole cell away if something goes wrong while filling it. */
  async #inCell<T>(cell: Cell, work: () => Promise<T>) {
    try {
      return await work()
    } catch (error) {
      await this.#removeCell(cell.id)
      throw error
    }
  }

  /** Once the main container has ended. That one stays, because its log is still needed. */
  #closeCell(cell: string) {
    // Under a lock, because the one who ends a container and the one who watches it both do this,
    // and a network cannot go while a container is still on its way out.
    return this.#lock(cell, async () => {
      for (const { Id, Labels } of await this.#containers({ [label.cell]: cell })) {
        if (mainKinds.includes(Labels[label.kind] as Kind)) continue
        // The log of this gateway holds the agent's requests.
        if (Labels[label.request]) await ifThere(this.#engine.stopContainer(Id, 'SIGKILL', 0))
        else await ifThere(this.#engine.removeContainer(Id))
      }
      await this.#removeNetworks(cell)
    })
  }

  #removeCell(cell: string) {
    return this.#lock(cell, async () => {
      for (const { Id } of await this.#containers({ [label.cell]: cell })) await ifThere(this.#engine.removeContainer(Id))
      await this.#removeNetworks(cell)
    })
  }

  async #removeNetworks(cell: string) {
    for (const { Name } of await this.#engine.networks(this.#own({ [label.cell]: cell }))) {
      await ifThere(this.#engine.removeNetwork(Name))
    }
  }

  /**
   * The gateways' way out. They cannot reach each other on it. One that is there already is only
   * used if this runner made it and it still has the settings that matter.
   */
  async #outerNetwork() {
    const name = `${this.#config.name}-outer`
    try {
      await this.#engine.createNetwork(name, {
        EnableIPv6: false,
        Options: { 'com.docker.network.bridge.enable_icc': 'false' },
        Labels: { [label.installation]: this.#config.name },
      })
    } catch (error) {
      if (!hasStatus(error, 409)) throw error
    }
    // Also right after making it, because the daemon can be set to add options of its own.
    const { Driver, Internal, EnableIPv6, Options, Labels } = await this.#engine.network(name)
    const option = (key: string) => Options?.[`com.docker.network.bridge.${key}`]
    const problems: string[] = []
    if (Labels?.[label.installation] !== this.#config.name) problems.push('was not made by this runner')
    if (Driver !== 'bridge') problems.push('is not a bridge')
    if (Internal) problems.push('has no way out')
    if (EnableIPv6) problems.push('uses IPv6')
    if (option('enable_icc') !== 'false') problems.push('lets containers reach each other')
    if ((option('gateway_mode_ipv4') ?? 'nat') !== 'nat' || option('trusted_host_interfaces')) {
      problems.push('lets others reach its containers')
    }
    if (problems.length > 0) {
      throw new RunnerError('not_ready', `The network ${name} cannot be used, because it ${problems.join(', ')}. Remove it, and the runner makes its own.`)
    }
    return name
  }

  #proxy(cell: Cell, name: string) {
    return proxyEnv(name, cell.passwords[name])
  }

  /** The one place that decides what a container may do. */
  #create(kind: Kind, options: CreateOptions) {
    const { name = `${kind.toLowerCase()}-${randomUUID()}`, program, networks = {}, env = {}, volumes = {}, stdin } = options
    const { memory, cpus } = options.resources ?? smallJob
    const folder = 'exec,nosuid,nodev,mode=1777'
    return this.#engine.createContainer(`${this.#config.name}-${name}`, {
      Image: program.image,
      Entrypoint: program.command,
      Cmd: [],
      User: users[kind],
      WorkingDir: volumes['/work'] ? '/work' : '/',
      Hostname: kind.toLowerCase(),
      Env: Object.entries({ HOME: '/home/run', ...env }).map(([key, value]) => `${key}=${value}`),
      Labels: this.#labels(kind, options.labels),
      Healthcheck: { Test: ['NONE'] },
      OpenStdin: stdin !== undefined,
      StdinOnce: stdin === 'once',
      HostConfig: {
        NetworkMode: Object.keys(networks)[0] ?? 'none',
        CapDrop: ['ALL'],
        CapAdd: options.capabilities ?? [],
        SecurityOpt: ['no-new-privileges'],
        Privileged: false,
        ReadonlyRootfs: true,
        Tmpfs: { '/tmp': options.tmpBytes ? `${folder},size=${options.tmpBytes}` : folder, '/home/run': folder },
        Mounts: Object.entries(volumes).map(([target, volume]) => ({
          Type: 'volume',
          Source: volume.name,
          Target: target,
          ReadOnly: volume.readOnly ?? false,
          // Otherwise Docker first fills an empty volume with what the image has there.
          VolumeOptions: { NoCopy: true },
        })),
        Memory: memory,
        MemorySwap: memory,
        NanoCpus: cpus * 1e9,
        PidsLimit: pidsLimit,
        Ulimits: options.maxFileBytes ? [{ Name: 'fsize', Soft: options.maxFileBytes, Hard: options.maxFileBytes }] : [],
        IpcMode: 'private',
        Init: true,
        RestartPolicy: { Name: 'no' },
        // Logs are read back from the start, so they must not rotate, except where nobody reads them.
        LogConfig: { Type: 'json-file', Config: kind === 'tools' ? { 'max-size': '10m' } : {} },
      },
      NetworkingConfig: { EndpointsConfig: networks },
    })
  }

  async #start(kind: Kind, options: CreateOptions, input?: object) {
    const { deadline = Infinity } = options
    const id = await this.#create(kind, options)
    if (!input) {
      mustBeInTime(deadline)
      await this.#engine.startContainer(id)
      return id
    }
    // Attached before the start, so a secret in the input is only ever in this stream.
    const stream = await this.#engine.attach(id)
    try {
      mustBeInTime(deadline)
      await this.#engine.startContainer(id)
      // Starting can take long, too. Without its input it has done nothing yet.
      mustBeInTime(deadline)
      stream.end(`${JSON.stringify(input)}\n`)
      return id
    } catch (error) {
      // First, or it would see its input end and could go on without any.
      await this.#engine.removeContainer(id).catch(() => {})
      stream.destroy()
      throw error
    }
  }

  async #write(id: string, line: string) {
    const stream = await this.#engine.attach(id)
    await new Promise<void>((resolve) => stream.end(`${line}\n`, resolve))
  }

  /** Runs a small job without a network to its end. */
  async #once(kind: 'prepare' | 'account' | 'clear', { keep = false, ...options }: CreateOptions & { keep?: boolean }) {
    const id = await this.#start(kind, options)
    let done = false
    try {
      await this.#engine.wait(id, AbortSignal.timeout(60_000))
      const { ExitCode } = (await this.#engine.container(id)).State
      if (ExitCode !== 0) throw new Error(`The ${kind} container ended with code ${ExitCode}.`)
      done = true
      return id
    } finally {
      if (!done || !keep) await ifThere(this.#engine.removeContainer(id))
    }
  }

  /** Gives fresh volumes to those who will use them. This is the only container that runs as root. */
  async #prepare(volumes: Record<string, { user: string; mode: string }>) {
    const steps = Object.values(volumes).map(({ user, mode }, i) => `chown 0:0 /v/${i} && chmod ${mode} /v/${i} && chown ${user} /v/${i}`)
    await this.#once('prepare', {
      program: { image: this.#config.gatewayImage, command: ['sh', '-c', steps.join(' && ')] },
      labels: {},
      volumes: Object.fromEntries(Object.keys(volumes).map((name, i) => [`/v/${i}`, { name }])),
      capabilities: ['CHOWN'],
    })
  }

  /** The last line a program printed, if it has the right shape. */
  async #result<T>(id: string, schema: z.ZodType<T>): Promise<T | null> {
    let last = ''
    for await (const line of this.#engine.logs(id)) if (line.stream === 'stdout') last = line.text ?? ''
    try {
      return schema.parse(JSON.parse(last))
    } catch {
      return null
    }
  }

  // Whether work can start here

  async #mustBeReady() {
    if (Date.now() < this.#readyUntil) return
    const { ready, problems } = await this.check()
    if (!ready) throw new RunnerError('not_ready', problems.join(' '))
  }

  async #engineProblem() {
    const { Version } = await this.#engine.version()
    // Written so that a version that is not a number is refused as well.
    return Number.parseInt(Version, 10) >= minEngine ? null : `Docker Engine ${minEngine} or newer is needed. This is ${Version}.`
  }

  async #problems() {
    // Again, because Docker can be exchanged while the runner is up.
    const engineProblem = await this.#engineProblem()
    if (engineProblem) return [engineProblem]
    const info = await this.#engine.info()
    if (info.OSType !== 'linux') return ['Docker has to run Linux containers.']
    const problems: string[] = []
    if (!info.MemoryLimit) problems.push('Docker cannot limit memory here.')
    if (!info.CpuCfsQuota) problems.push('Docker cannot limit CPU time here.')
    if (!info.PidsLimit) problems.push('Docker cannot limit the number of processes here.')
    const { gatewayImage, programs, agents } = this.#config
    for (const image of new Set([gatewayImage, ...images(programs, agents)])) {
      try {
        await this.#engine.image(image)
      } catch (error) {
        if (!hasStatus(error, 404)) throw error
        problems.push(`The image ${image} is missing.`)
      }
    }
    try {
      await this.#outerNetwork()
    } catch (error) {
      if (!(error instanceof RunnerError)) throw error
      problems.push(error.message)
    }
    return problems.length > 0 ? problems : this.#probe()
  }

  /** Puts a container in place of the agent and one in place of the tools, and lets them try to get out. */
  async #probe() {
    const { gatewayImage, agents, resources } = this.#config
    const kinds = ['agent', 'tools'] as const
    const cell = await this.#openCell({}, [{ name: 'agent', hosts: agents.claude.hosts }, toolsAccess(this.#config)])
    try {
      const outer = await this.#outerNetwork()
      const outside = (await this.#engine.container(cell.gateway)).NetworkSettings.Networks[outer].IPAddress
      const found = await Promise.all(
        kinds.map(async (name) => {
          const probe: ProbeConfig = {
            name,
            password: cell.passwords[name],
            forbidden: forbiddenFor(name, this.#config, [`${outside}:8080`]),
            plain: name === 'tools',
            outside,
            memory: resources[name].memory,
            pids: pidsLimit,
          }
          const id = await this.#start('probe', {
            program: { image: gatewayImage, command: ['node', '/app/probe.ts'] },
            labels: cell.labels,
            networks: { [cell.network]: {} },
            env: { PROBE: JSON.stringify(probe) },
            resources: resources[name],
          })
          await this.#engine.wait(id, AbortSignal.timeout(60_000))
          const problems = await this.#result(id, z.array(z.string()))
          return (problems ?? ['did not finish']).map((problem) => `A test container in place of the ${name} ${problem}.`)
        }),
      )
      return found.flat()
    } finally {
      await this.#removeCell(cell.id)
    }
  }

  // Names, labels and notes

  #labels(kind: Kind | 'network' | 'work' | 'clean' | 'drop' | 'checked' | 'account' | 'note', labels: Labels): Labels {
    return { ...labels, [label.installation]: this.#config.name, [label.kind]: kind }
  }

  #own(labels: Labels): Labels {
    return { ...labels, [label.installation]: this.#config.name }
  }

  #containers(labels: Labels) {
    return this.#engine.containers(this.#own(labels))
  }

  async #running(labels: Labels) {
    return (await this.#containers(labels)).filter(({ State }) => State === 'running')
  }

  async #isRunning(id: string) {
    return (await this.#engine.container(id)).State.Running
  }

  /** The newest container of this kind that has started. */
  async #latest(run: RunId, kind: Kind): Promise<Container | null> {
    let latest: Container | null = null
    for (const { Id, State } of await this.#containers({ [label.run]: run, [label.kind]: kind })) {
      if (State === 'created') continue
      try {
        const container = await this.#engine.container(Id)
        if (!latest || container.State.StartedAt > latest.State.StartedAt) latest = container
      } catch (error) {
        if (!hasStatus(error, 404)) throw error
      }
    }
    return latest
  }

  #workVolume(run: RunId) {
    return `${this.#config.name}-work-${run}`
  }

  #cleanVolume(run: RunId) {
    return `${this.#config.name}-clean-${run}`
  }

  /** Commits as the agent sent them. */
  #dropVolume(run: RunId) {
    return `${this.#config.name}-drop-${run}`
  }

  /** Commits that have passed the check. */
  #checkedVolume(run: RunId) {
    return `${this.#config.name}-checked-${run}`
  }

  #accountVolume(account: AccountId) {
    return `${this.#config.name}-account-${account}`
  }

  /** Which program an account is for. Those from before there were several have no label. */
  async #agentOf(account: AccountId) {
    return agentNamed((await this.#engine.volume(this.#accountVolume(account))).Labels)
  }

  #noteName(key: string) {
    return `${this.#config.name}-note-${key}`
  }

  async #hasVolume(name: string) {
    try {
      await this.#engine.volume(name)
      return true
    } catch (error) {
      if (hasStatus(error, 404)) return false
      throw error
    }
  }

  /** Returns what the note says: this value, or that of an earlier note. */
  async #note<T>(key: string, labels: Labels, value: T): Promise<T> {
    const all = this.#labels('note', { ...labels, [label.value]: JSON.stringify(value) })
    const { Labels } = await this.#engine.createVolume(this.#noteName(key), all)
    return JSON.parse(Labels?.[label.value] ?? 'null') as T
  }

  async #readNote<T>(key: string): Promise<T | null> {
    try {
      const { Labels } = await this.#engine.volume(this.#noteName(key))
      return JSON.parse(Labels?.[label.value] ?? 'null') as T
    } catch (error) {
      if (hasStatus(error, 404)) return null
      throw error
    }
  }

  async #mustExist(run: RunId) {
    parse(idSchema, run)
    if (!(await this.#hasVolume(this.#workVolume(run)))) throw new RunnerError('not_found', 'No such run.')
  }

  #isStopped(run: RunId) {
    return this.#hasVolume(this.#noteName(stopKey(run)))
  }

  async #mustNotBeStopped(run: RunId) {
    if (await this.#isStopped(run)) throw new RunnerError('stopped', 'This run was stopped.')
  }

  /** One after the other for each run, account and cell. Whoever needs several takes them in that order. */
  async #lock<T>(key: string, work: () => Promise<T>): Promise<T> {
    const mine = (this.#locks.get(key) ?? Promise.resolve()).then(work)
    const settled = mine.then(
      () => {},
      () => {},
    )
    this.#locks.set(key, settled)
    try {
      return await mine
    } finally {
      if (this.#locks.get(key) === settled) this.#locks.delete(key)
    }
  }
}

const images = (programs: DockerConfig['programs'], agents: DockerConfig['agents']) =>
  [
    ...Object.values(programs),
    ...Object.values(agents).flatMap(({ programs: { signIn, ...others } }) => [...Object.values(signIn), ...Object.values(others)]),
  ].map(({ image }) => image)

/** The request on a line that the gateway printed, with `ask` null if it makes no sense. */
export function readRequest(text: string | null) {
  if (text === null) return null
  let line: GatewayLine
  try {
    line = JSON.parse(text) as GatewayLine
  } catch {
    return null
  }
  if (!('request' in line)) return null
  return { id: line.request.id, ask: agentAskSchema.safeParse(line.request.ask).data ?? null }
}

export function cut(event: RunnerEventBody): RunnerEventBody {
  if (event.kind === 'message') return { ...event, text: cutText(event.text) }
  if (event.kind === 'command') return { ...event, command: cutText(event.command), output: cutText(event.output) }
  return { ...event, files: event.files.slice(0, maxEventFiles) }
}
