/**
 * A runner that only exists in memory, for tests. It starts no containers, runs no commands and
 * isolates nothing, so it must never be offered to users.
 *
 * It does not know git: it takes commit IDs at their word, so the rules that need history or
 * file contents (`mayRewrite`, `startingCommit`, `committerEmail`, `allowWorkflowChanges`) are
 * not applied, and it never reports a branch as rewritten.
 */
import { randomUUID } from 'node:crypto'
import { EventEmitter, once } from 'node:events'
import { setImmediate as nextTurn } from 'node:timers/promises'
import { RunnerError } from './error.ts'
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
} from './input.ts'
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
  cutText,
  defaultLimits,
} from './runner.ts'

/** What the pretend agent does, one after the other. After the last step it is done. */
export type AgentStep =
  | { do: 'say'; text: string }
  | { do: 'run'; command: string; exitCode: number; output: string }
  | { do: 'change'; repository: string; files: string[] }
  /** Sends a request, which may be malformed, waits for the answer and says it. */
  | { do: 'ask'; request: unknown }
  /** Goes silent until something ends it. */
  | { do: 'hang' }
  | { do: 'fail'; end: Extract<StageEnd, { outcome: 'failed' }> }

export interface FakeOptions {
  limits?: Partial<Limits>
  /** Turns the prompt into what the agent does. By default it says one thing and is done. */
  agent?: (prompt: string) => AgentStep[]
  /** Runs just before a push takes effect. If it throws, the result of the push is unknown. */
  beforePush?: () => Promise<void>
}

/** The only code the pretend sign-in accepts. */
export const fakeSignInCode = 'fake-code'

interface FakeRequest {
  request: AgentRequest
  answer: Answer | null
  push: Promise<PublishResult> | null
  pushing: boolean
}

interface FakeRun {
  /** When its first stage started, in milliseconds. */
  began: number
  status: RunStatus
  account: AccountId | null
  events: RunnerEvent[]
  requests: Map<RequestId, FakeRequest>
  /** Emits `change` after every change to the run. */
  changes: EventEmitter
}

interface FakeSignIn {
  account: AccountId
  status: SignInStatus
  timer: NodeJS.Timeout
}

/** What outlives a runner: containers, volumes and the code host. Several runners can share one. */
export class FakeWorld {
  readonly options: FakeOptions
  readonly limits: Limits
  readonly runs = new Map<RunId, FakeRun>()
  /** Every run that was ever stopped, also if it is removed or was never there. */
  readonly stopped = new Set<RunId>()
  readonly accounts = new Map<AccountId, AccountDetails>()
  /** What the operator has installed. */
  agents: InstalledAgent[] = [
    { name: 'claude', models: ['opus'] },
    { name: 'codex', models: ['gpt-6'] },
  ]
  /** What each run was to work with, by run. */
  readonly work = new Map<RunId, WorkInput>()
  readonly signIns = new Map<SignInId, FakeSignIn>()
  /** The code host: the commit of each branch, by the repository's address. */
  readonly repositories = new Map<string, Map<string, string>>()
  /** What `check()` reports. */
  problems: string[] = []
  /** Whether asking who is signed in fails. */
  accountsUnreadable = false

  constructor(options: FakeOptions = {}) {
    this.options = options
    this.limits = { ...defaultLimits, ...options.limits }
  }
}

const now = () => new Date().toISOString()

function end(run: FakeRun, stage: Stage, how: StageEnd) {
  const status = run.status[stage]
  if (status.state !== 'running') return
  run.status[stage] = { state: 'ended', startedAt: status.startedAt, endedAt: now(), end: how }
  run.changes.emit('change')
}

const isRunning = (run: FakeRun, stage: Stage) => run.status[stage].state === 'running'

function endSignIn(signIn: FakeSignIn, state: 'failed' | 'cancelled' | 'timed_out') {
  if (signIn.status.state !== 'waiting') return
  clearTimeout(signIn.timer)
  signIn.status = { state, output: signIn.status.output }
}

export class FakeRunner implements Runner {
  readonly #world: FakeWorld

  constructor(world = new FakeWorld()) {
    this.#world = world
  }

  async check() {
    const problems = [...this.#world.problems]
    return { ready: problems.length === 0, problems }
  }

  async prepare() {}

  async agents() {
    return structuredClone(this.#world.agents)
  }

  async startSignIn(account: AccountId, method: SignInMethod, agent: AgentName = 'claude') {
    parse(idSchema, account)
    parse(signInMethodSchema, method)
    if (!this.#world.agents.some(({ name }) => name === parse(agentNameSchema, agent))) throw new RunnerError('not_ready', 'This program is not installed here.')
    if (method === (agent === 'claude' ? 'api_key' : 'console')) throw new RunnerError('invalid', 'This program has no such way to sign in.')
    this.#mustBeReady()
    this.#mustBeFree(account)
    this.#removeSignIns(account)
    const id = randomUUID()
    const signIn: FakeSignIn = {
      account,
      status: { state: 'waiting', output: 'Open https://claude.example/sign-in and paste the code here:\n' },
      timer: setTimeout(() => endSignIn(signIn, 'timed_out'), this.#world.limits.signInMs),
    }
    signIn.timer.unref()
    this.#world.signIns.set(id, signIn)
    return id
  }

  async signIn(id: SignInId) {
    const { account, status } = this.#signIn(id)
    const { state, output } = status
    if (state === 'waiting') return { state, output }
    if (this.#world.accountsUnreadable) return { state: 'unknown' as const, output }
    const details = this.#world.accounts.get(account)
    if (details) return { state: 'done' as const, output, account: { ...details } }
    return { state: state === 'done' ? ('failed' as const) : state, output }
  }

  async enterCode(id: SignInId, code: string) {
    const signIn = this.#signIn(id)
    parse(signInCodeSchema, code)
    if (signIn.status.state !== 'waiting') throw new RunnerError('conflict', 'This sign-in has ended.')
    if (code !== fakeSignInCode) {
      signIn.status.output += 'That code is not valid.\n'
      return endSignIn(signIn, 'failed')
    }
    clearTimeout(signIn.timer)
    const account: AccountDetails = { kind: 'fake', expiresAt: null }
    this.#world.accounts.set(signIn.account, account)
    signIn.status = { state: 'done', output: `${signIn.status.output}Signed in.\n`, account }
  }

  async cancelSignIn(id: SignInId) {
    endSignIn(this.#signIn(id), 'cancelled')
  }

  async account(account: AccountId) {
    parse(idSchema, account)
    this.#mustBeFree(account)
    if (this.#world.accountsUnreadable) throw new Error('The account could not be read.')
    return structuredClone(this.#world.accounts.get(account) ?? null)
  }

  async removeAccount(account: AccountId) {
    parse(idSchema, account)
    this.#mustNotBeWorking(account)
    this.#removeSignIns(account)
    return { output: this.#world.accounts.delete(account) ? 'Signed out.\n' : '' }
  }

  async startStage<S extends Stage>(id: RunId, stage: S, input: StageInput[S]) {
    parse(idSchema, id)
    parse(stageSchema, stage)
    // Everything is checked before the run is recorded, so a refused call leaves nothing behind.
    const start =
      stage === 'fetch' ? this.#prepareFetch(parse(fetchInputSchema, input)) : this.#prepareWork(parse(workInputSchema, input))
    this.#mustBeReady()
    const run = this.#world.runs.get(id) ?? {
      began: Date.now(),
      status: { fetch: { state: 'not_started' }, work: { state: 'not_started' } },
      account: null,
      events: [],
      requests: new Map(),
      changes: new EventEmitter().setMaxListeners(0),
    }
    if (this.#world.stopped.has(id)) throw new RunnerError('stopped', 'This run was stopped.')
    if (isRunning(run, stage)) throw new RunnerError('conflict', `This run's ${stage} stage is already running.`)
    if (stage === 'work' && run.status.work.state === 'ended') throw new RunnerError('conflict', 'This run has already worked.')
    if (Date.now() >= run.began + this.#world.limits.totalMs) throw new RunnerError('timed_out', 'This run has taken as long as it may.')
    start(run)
    this.#world.runs.set(id, run)
    if (stage === 'work') this.#world.work.set(id, structuredClone(input) as WorkInput)
  }

  async requests(id: RunId) {
    const run = this.#run(id)
    if (this.#world.stopped.has(id)) return []
    return [...run.requests.values()].filter(({ answer }) => !answer).map(({ request }) => structuredClone(request))
  }

  async publish(id: RunId, requestId: RequestId, input: AllowedPush) {
    const run = this.#run(id)
    const allowed = parse(allowedPushSchema, input)
    const entry = this.#request(run, requestId)
    if (entry.push) return structuredClone(await entry.push)
    if (this.#world.stopped.has(id)) throw new RunnerError('stopped', 'This run was stopped.')

    const { request } = entry
    if (request.kind !== 'publish') throw new RunnerError('invalid', 'The agent did not ask to publish.')
    if (entry.answer) throw new RunnerError('conflict', 'This request was already answered.')
    const asked = new Map(request.branches.map((branch) => [branch.name, branch.commit]))
    if (allowed.repository !== request.repository || allowed.branches.some(({ name, commit }) => asked.get(name) !== commit)) {
      throw new RunnerError('invalid', 'This allows something the agent did not ask for.')
    }
    if ([...run.requests.values()].some(({ pushing }) => pushing)) {
      throw new RunnerError('conflict', 'This run is already publishing.')
    }
    entry.pushing = true
    entry.push = this.#push(allowed).finally(() => {
      entry.pushing = false
    })
    return structuredClone(await entry.push)
  }

  async published(id: RunId, requestId: RequestId) {
    const { push } = this.#request(this.#run(id), requestId)
    return push && structuredClone(await push)
  }

  async answer(id: RunId, requestId: RequestId, input: Answer) {
    const run = this.#run(id)
    const entry = this.#request(run, requestId)
    const answer = parse(answerSchema, input)
    entry.answer ??= answer
    run.changes.emit('change')
  }

  async status(id: RunId) {
    return structuredClone(this.#run(id).status)
  }

  async *events(id: RunId, after: Cursor, { follow = true }: { follow?: boolean } = {}) {
    const run = this.#run(id)
    let next = parse(cursorSchema, after)
    while (true) {
      while (next < run.events.length) yield structuredClone(run.events[next++])
      if (!follow || (!isRunning(run, 'fetch') && !isRunning(run, 'work'))) return
      await once(run.changes, 'change')
    }
  }

  async stop(id: RunId) {
    parse(idSchema, id)
    this.#world.stopped.add(id)
    const run = this.#world.runs.get(id)
    if (!run) return
    end(run, 'fetch', { outcome: 'stopped' })
    end(run, 'work', { outcome: 'stopped' })
  }

  async remove(id: RunId) {
    await this.stop(id)
    this.#world.runs.delete(id)
  }

  async list() {
    return [...this.#world.runs.keys()]
  }

  #run(id: RunId) {
    const run = this.#world.runs.get(parse(idSchema, id))
    if (!run) throw new RunnerError('not_found', 'No such run.')
    return run
  }

  #request(run: FakeRun, id: RequestId) {
    const request = run.requests.get(parse(idSchema, id))
    if (!request) throw new RunnerError('not_found', 'No such request.')
    return request
  }

  #signIn(id: SignInId) {
    const signIn = this.#world.signIns.get(parse(idSchema, id))
    if (!signIn) throw new RunnerError('not_found', 'No such sign-in.')
    return signIn
  }

  #removeSignIns(account: AccountId) {
    for (const [id, signIn] of this.#world.signIns) {
      if (signIn.account !== account) continue
      endSignIn(signIn, 'cancelled')
      this.#world.signIns.delete(id)
    }
  }

  #mustBeReady() {
    if (this.#world.problems.length > 0) throw new RunnerError('not_ready', this.#world.problems.join(' '))
  }

  #mustNotBeWorking(account: AccountId) {
    if ([...this.#world.runs.values()].some((run) => run.account === account && isRunning(run, 'work'))) {
      throw new RunnerError('conflict', 'A run is using this account.')
    }
  }

  /** Two containers renewing the same sign-in is untested, so an account does one thing at a time. */
  #mustBeFree(account: AccountId) {
    this.#mustNotBeWorking(account)
    if ([...this.#world.signIns.values()].some((signIn) => signIn.account === account && signIn.status.state === 'waiting')) {
      throw new RunnerError('conflict', 'Someone is signing in to this account.')
    }
  }

  #prepareFetch(input: FetchInput) {
    return (run: FakeRun) => {
      run.status.fetch = { state: 'running', startedAt: now() }
      void this.#fetch(run, input)
    }
  }

  async #fetch(run: FakeRun, input: FetchInput) {
    await nextTurn()
    const commits = new Set(this.#world.repositories.get(input.url)?.values())
    const missing = input.branches.find(({ commit }) => !commits.has(commit))
    end(
      run,
      'fetch',
      missing
        ? { outcome: 'failed', reason: 'error', message: `Could not fetch ${missing.name} of ${input.repository}.` }
        : { outcome: 'done' },
    )
  }

  #prepareWork(input: WorkInput) {
    return (run: FakeRun) => {
      if (!this.#world.accounts.has(input.account)) throw new RunnerError('not_found', 'This account is not signed in.')
      this.#mustBeFree(input.account)
      const steps = this.#world.options.agent?.(input.prompt) ?? [{ do: 'say', text: 'Nothing to do.' }]
      run.account = input.account
      run.status.work = { state: 'running', startedAt: now() }
      void this.#work(run, steps)
    }
  }

  async #work(run: FakeRun, steps: AgentStep[]) {
    const { totalMs, silenceMs } = this.#world.limits
    const total = setTimeout(() => end(run, 'work', { outcome: 'timed_out', limit: 'total' }), run.began + totalMs - Date.now())
    const silence = setTimeout(() => end(run, 'work', { outcome: 'timed_out', limit: 'silence' }), silenceMs)
    const log = (body: RunnerEventBody) => {
      silence.refresh()
      run.events.push({ cursor: run.events.length + 1, at: now(), ...body })
      run.changes.emit('change')
    }
    /** Waits until the condition holds, or the stage has ended. */
    const until = async (condition: () => boolean) => {
      while (isRunning(run, 'work') && !condition()) await once(run.changes, 'change')
    }

    for (const step of steps) {
      await nextTurn()
      if (!isRunning(run, 'work')) break
      switch (step.do) {
        case 'say':
          log({ kind: 'message', text: cutText(step.text) })
          break
        case 'run':
          log({ kind: 'command', command: cutText(step.command), exitCode: step.exitCode, output: cutText(step.output) })
          break
        case 'change':
          log({ kind: 'files', repository: step.repository, files: [...step.files], total: step.files.length })
          break
        case 'ask': {
          const asked = agentAskSchema.safeParse(step.request)
          if (!asked.success) {
            log({ kind: 'message', text: 'The request was malformed.' })
            break
          }
          const entry: FakeRequest = { request: { ...asked.data, id: randomUUID() }, answer: null, push: null, pushing: false }
          run.requests.set(entry.request.id, entry)
          await until(() => entry.answer !== null)
          if (isRunning(run, 'work') && entry.answer) log({ kind: 'message', text: cutText(entry.answer.message) })
          break
        }
        case 'hang':
          await until(() => false)
          break
        case 'fail':
          end(run, 'work', step.end)
          break
      }
    }
    end(run, 'work', { outcome: 'done' })
    clearTimeout(total)
    clearTimeout(silence)
  }

  async #push(allowed: AllowedPush): Promise<PublishResult> {
    try {
      await this.#world.options.beforePush?.()
    } catch {
      return { result: 'unknown' }
    }
    const host = this.#world.repositories.get(allowed.url)
    if (!host) return { result: 'refused', reason: 'The repository could not be reached.' }
    const moved = allowed.branches.find(({ name, expected }) => (host.get(name) ?? null) !== expected)
    if (moved) return { result: 'refused', reason: `${moved.name} is not where Sprout left it. Sync first.` }
    for (const { name, commit } of allowed.branches) host.set(name, commit)
    return {
      result: 'pushed',
      branches: allowed.branches.map(({ name, commit, expected }) => ({
        name,
        before: expected,
        after: commit,
        rewritten: false,
      })),
    }
  }
}
