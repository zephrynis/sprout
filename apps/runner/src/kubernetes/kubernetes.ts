/**
 * Runs agents in Kubernetes pods. See docs/agents-design.md, sections 3, 5 and 10. It works like the
 * Docker backend, so this only explains what is different. The words are the same, too: a cell is a
 * gateway and those who may use it.
 *
 * - Everything is in one namespace, where charts/sprout installs policies that shut every pod in and
 *   let only gateways out. Each cell adds one policy, by which its own pods reach each other. So a
 *   policy that is missing or late never opens anything.
 * - A new pod is not shut in at once, so each waits for that before its program starts: see
 *   `../gateway/wait.ts`.
 * - Names are not looked up in the cluster. Each pod is told the addresses of its cell.
 * - A pod can be deleted at any time, for example when its node is emptied, and what it printed goes
 *   with it. So how it began and ended, and what a push did, is kept in notes, which are ConfigMaps.
 * - What a program gets on standard input comes from a Secret that is deleted once it has started, by
 *   the next runner if this one is gone by then. Without its Secret a pod cannot start. So of a pod
 *   that ended before its program started it is certain that nothing was handed over, and whatever it
 *   was for can be tried again.
 */
import { createHash, randomBytes, randomUUID } from 'node:crypto'
import { isIPv4 } from 'node:net'
import { setTimeout as sleep } from 'node:timers/promises'
import { z } from 'zod'
import {
  type Access,
  type DockerConfig,
  type Kind,
  type Program,
  type Resources,
  type SignInEnd,
  accountResult,
  agentIn,
  agentNamed,
  agentTitles,
  changesResult,
  checkResult,
  checkTmp,
  maxFetchOutput,
  mustBeInTime,
  mustBelongTo,
  pushTmp,
  withTmp,
  withoutColors,
  cut,
  fetchResult,
  forbiddenFor,
  gatewayConfig,
  hostOf,
  installedAgents,
  label,
  mainKinds,
  maxSignInBytes,
  maxSignInText,
  newPasswords,
  proxyEnv,
  pushResult,
  readRequest,
  readerFor,
  signInProgram,
  prepareMs,
  readyMs,
  signOutMs,
  smallJob,
  toolsAccess,
  users,
} from '../docker/docker.ts'
import { type Labels, maxLineBytes } from '../docker/engine.ts'
import { RunnerError } from '../error.ts'
import { rangesOf } from '../gateway/addresses.ts'
import { openPort, shutPort } from '../gateway/control.ts'
import type { GatewayAnswer, GatewayConfig } from '../gateway/gateway.ts'
import type { ProbeConfig } from '../gateway/probe.ts'
import type { WaitConfig } from '../gateway/wait.ts'
import {
  type AgentName,
  type AllowedPush,
  type Answer,
  type FetchInput,
  type SignInMethod,
  type StageInput,
  type WorkInput,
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
} from '../runner.ts'
import { Cluster, type ClusterAccess, type Pod, hasStatus, isOver } from './cluster.ts'

/** Set by the operator. The images need `/bin/sh`. */
export interface KubernetesConfig extends Omit<DockerConfig, 'socketPath'> {
  cluster: ClusterAccess
  /**
   * Addresses in the cluster, as `address:port`, that are certainly up and that no run may reach: the
   * cluster's API, and its name server if known. Each pod waits until it cannot reach them.
   */
  clusterAddresses: string[]
  /** The labels of the pod that runs `../gateway/control.ts`, which the chart keeps running. */
  control: Labels
  /** Starts work also where pods can get out directly. Then only the agent's good will keeps it in. */
  allowUnrestrictedNetwork: boolean
  /**
   * Starts work also where nothing limits the processes of a single pod. Then all runs on a node share
   * one limit, and any of them can use it up for the others.
   */
  allowSharedProcessLimit: boolean
  /** Sizes as Kubernetes writes them, such as `10Gi`. */
  storage: { className?: string; work: string; clean: string; account: string }
  pods: PodSettings
}

export interface PodSettings {
  imagePullPolicy?: string
  imagePullSecrets?: { name: string }[]
  runtimeClassName?: string
  nodeSelector?: Record<string, string>
  tolerations?: object[]
}

interface PodOptions {
  name?: string
  /** Gets the user and limits of this kind instead of its own. */
  as?: Kind
  program: Program
  labels: Labels
  /** Without one, the pod can reach nothing at all. */
  cell?: Cell
  /** Addresses by name, besides the gateway's. */
  hosts?: Record<string, string>
  env?: Record<string, string>
  /** Claims by where they are mounted. */
  volumes?: Record<string, { name: string; readOnly?: boolean }>
  tmpBytes?: number
  resources?: Resources
  /** How much of its memory is kept free for it. All of it, if left out. */
  memorySetAside?: number
  /** Whether something is written to it later. */
  stdin?: boolean
  /** How long it can run at most, also while there is no runner. */
  maxMs: number
  /** Also puts what it prints as errors into its output. */
  withErrors?: boolean
  /** Has to run on this node. */
  node?: string
}

interface Input {
  value: object
  /** Comes before anything the program does. */
  before?(pod: string): Promise<void>
  /** Takes that back, once it is certain that the program never started. */
  undo?(pod: string): Promise<void>
}

interface Cell {
  id: string
  /** The gateway's address. */
  gateway: string
  labels: Labels
  passwords: Record<string, string>
}

interface Began {
  pod: string
  at: string
}

interface Ended<T> {
  end: T
  at: string
}

const megabyte = 1024 * 1024

/** How long a pod may take to start, which can include fetching its image. */
const startMs = 120_000
/** Added to the time a pod has at most, so that the runner's own limits come first. */
const slackMs = startMs + 60_000
const waitMs = 45_000
/** What a Secret can hold. */
const maxInputBytes = 1_000_000

/** The most that a node may let one pod have. A setting of the node, `podPidsLimit`, which many leave out. */
const maxPodProcesses = 4096
/**
 * Prints `all` if that many processes could be started, then `full`, and keeps them. They are copies
 * of the shell that wait, which takes the least memory. After a first failure the shell can start
 * nothing more, so the rest needs no process.
 */
const startProcesses = (count: number) =>
  [
    'while read -r a b limit rest; do [ "$a $b" = "Max processes" ] && [ "$limit" != unlimited ] && [ "$limit" -lt 16384 ] && echo user; done < /proc/self/limits',
    'mkfifo /tmp/wait && exec 3<>/tmp/wait || exit 1',
    `(i=0; while [ $i -lt ${count} ]; do read -r x <&3 & i=$((i+1)); done; echo all)`,
    'echo full',
  ].join('\n')

/**
 * Only where the operator does without a limit for each pod. This limits the user that runs
 * repository code, so all runs on a node share it. The other users are common ones, and would be
 * held to account for the processes of someone else's pods.
 */
const toolsProcesses = 1024
const limitProcesses = `if (ulimit -u ${toolsProcesses}) 2>/dev/null; then ulimit -u ${toolsProcesses}; else ulimit -p ${toolsProcesses}; fi || exit 1; `

/** Those that get something on standard input as they start. */
const withInput: Kind[] = ['fetch', 'push', 'agent']

/** Seconds between asking a pod to end and forcing it. The agent gets a moment to finish. */
const graceSeconds: Partial<Record<Kind, number>> = { agent: 10, signIn: 2 }

/** Those that a node keeps trying to do away with by itself. The runner tells the operator instead. */
const cannotStart = ['ErrImagePull', 'ImagePullBackOff', 'InvalidImageName', 'ErrImageNeverPull', 'CreateContainerConfigError', 'CreateContainerError', 'RunContainerError']

const stateOf = (pod: Pod | null) => pod?.status.containerStatuses?.[0]?.state
const hasStarted = (pod: Pod) => Boolean(stateOf(pod)?.running || stateOf(pod)?.terminated)
const isRunning = (pod: Pod) => hasStarted(pod) && !isOver(pod)
/** Those of the cluster's own addresses that are written as numbers, without the port. */
const addressesIn = (targets: string[]) => targets.map((target) => target.slice(0, target.lastIndexOf(':'))).filter((address) => isIPv4(address))
const nameOf = ({ metadata }: { metadata: { name: string } }) => metadata.name
const labelsOf = ({ metadata }: { metadata: { labels?: Labels } }) => metadata.labels ?? {}
const seconds = (ms: number) => Math.ceil(ms / 1000)

export class KubernetesRunner implements Runner {
  readonly #config: KubernetesConfig
  readonly #cluster: Cluster
  readonly #closed = new AbortController()
  readonly #locks = new Map<string, Promise<void>>()
  readonly #watches = new Map<string, Promise<void>>()
  readonly #publishing = new Map<string, Promise<PublishResult>>()
  readonly #signedIn = new Map<SignInId, AccountDetails | null>()
  /** Requests by gateway, for as long as it is followed. Its output is not kept for ever. */
  readonly #heard = new Map<string, Map<RequestId, AgentRequest>>()
  #readyUntil = 0
  #checking: ReturnType<Runner['check']> | null = null
  /** When `prepare` may begin the next check. */
  #prepareFrom = 0

  private constructor(config: KubernetesConfig) {
    // Throws now if one makes no sense, and not in each gateway.
    rangesOf(config.blockedAddresses)
    this.#config = config
    this.#cluster = new Cluster(config.cluster)
  }

  /** Takes over what an earlier runner left. Only one may be open for an installation. */
  static async open(config: KubernetesConfig) {
    const runner = new KubernetesRunner(config)
    await runner.#recover()
    return runner
  }

  /** Lets go of the pods without ending them. */
  async close() {
    this.#closed.abort()
    await Promise.all(this.#watches.values())
    this.#cluster.close()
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
    const problems = await this.#probe().catch((error: Error) => [`Kubernetes does not work: ${error.message}`])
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
      await this.#cluster.delete('configmaps', this.#noteName(`removed-${account}`))
      const volume = this.#accountVolume(account)
      if (!(await this.#hasVolume(volume))) {
        await this.#createVolume(volume, 'account', { [label.account]: account, [label.agent]: name }, this.#config.storage.account)
      } else mustBelongTo({ [label.agent]: await this.#agentOf(account) }, name)

      const id = randomUUID()
      const { signInMs } = this.#config.limits
      const cell = await this.#openCell(
        { [label.account]: account, [label.signIn]: id },
        [{ name: 'signIn', hosts: agent.hosts }],
        signInMs,
      )
      const pod = await this.#inCell(cell, () =>
        this.#start('signIn', {
          program,
          labels: cell.labels,
          cell,
          env: this.#proxy(cell, 'signIn'),
          volumes: { [agent.home]: { name: volume } },
          stdin: true,
          withErrors: true,
          maxMs: signInMs,
        }),
      )
      this.#watchSignIn(pod, cell.labels, Date.now())
      return id
    })
  }

  async signIn(id: SignInId): Promise<SignInStatus> {
    const pod = await this.#signInPod(id)
    const output = await this.#printed(nameOf(pod))
    const state = await this.#signInState(pod)
    if (state === 'waiting') return { state, output }

    // How the program ended does not say whether it had saved a sign-in by then.
    const account = await this.#signedInBy(id, labelsOf(pod)[label.account])
    if (account === 'unknown') return { state: 'unknown', output }
    if (account) return { state: 'done', output, account: { ...account } }
    return { state: state === 'done' ? 'failed' : state, output }
  }

  async enterCode(id: SignInId, code: string) {
    parse(signInCodeSchema, code)
    const pod = await this.#signInPod(id)
    if ((await this.#signInState(pod)) !== 'waiting') throw new RunnerError('conflict', 'This sign-in has ended.')
    await this.#cluster.write(nameOf(pod), `${code}\n`)
  }

  async cancelSignIn(id: SignInId) {
    const pod = await this.#signInPod(id)
    if ((await this.#signInState(pod)) === 'waiting') await this.#endSignIn(nameOf(pod), labelsOf(pod), 'cancelled')
  }

  async account(account: AccountId) {
    parse(idSchema, account)
    return this.#lock(account, async () => {
      await this.#mustBeFree(account)
      return (await this.#hasAccount(account)) ? this.#accountDetails(account) : null
    })
  }

  async removeAccount(account: AccountId) {
    parse(idSchema, account)
    return this.#lock(account, async () => {
      const mine = { [label.account]: account }
      if ((await this.#active({ ...mine, [label.kind]: 'agent' })).length > 0) {
        throw new RunnerError('conflict', 'A run is using this account.')
      }
      const volume = this.#accountVolume(account)
      if (!(await this.#hasAccount(account))) return { output: '' }
      await this.#removeSignIns(account)
      const output = await this.#signOut(account)
      await this.#once('account', {
        // A volume can have a folder of its own file system, which nobody else may delete.
        program: {
          image: this.#config.gatewayImage,
          command: ['find', '/account', '-mindepth', '1', '-maxdepth', '1', '!', '-name', 'lost+found', '-exec', 'rm', '-rf', '{}', '+'],
        },
        labels: mine,
        volumes: { '/account': { name: volume } },
      })
      // The pods of runs that ended still hold the claim. A claim that is deleted can never be used
      // again, so until the last of them is gone it only counts as removed.
      if ((await this.#pods(mine)).length > 0) await this.#note(`removed-${account}`, mine, true)
      else await this.#removeVolume(volume)
      return { output }
    })
  }

  async startStage<S extends Stage>(run: RunId, stage: S, input: StageInput[S]) {
    parse(idSchema, run)
    parse(stageSchema, stage)
    const start =
      stage === 'fetch' ? this.#prepareFetch(run, parse(fetchInputSchema, input)) : this.#prepareWork(run, parse(workInputSchema, input))
    await this.#mustBeReady()
    await this.#lock(run, async () => {
      await this.#mustNotBeStopped(run)
      const isNew = !(await this.#hasVolume(this.#workVolume(run)))
      if (!isNew) {
        mustBeInTime(await this.#deadline(run))
        const { state } = await this.#stageStatus(run, stage)
        if (state === 'running') throw new RunnerError('conflict', `This run's ${stage} stage is already running.`)
        if (stage === 'work' && state === 'ended') throw new RunnerError('conflict', 'This run has already worked.')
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
      publishing = this.#publish(run, request, allowed).then((result) => result ?? { result: 'unknown' as const }).finally(() => this.#publishing.delete(key))
      this.#publishing.set(key, publishing)
    }
    return publishing
  }

  async published(run: RunId, request: RequestId) {
    parse(idSchema, request)
    await this.#mustExist(run)
    await this.#publishing.get(`${run}/${request}`)?.catch(() => {})
    return this.#publish(run, request)
  }

  /** Only the caller with an allowance may start a job. Never wait for a job under the run lock. */
  async #publish(run: RunId, request: RequestId, allowed?: AllowedPush): Promise<PublishResult | null> {
    while (!this.#closed.signal.aborted) {
      const step = await this.#lock(run, () => this.#publishStep(run, request, allowed))
      if (!step || !('wait' in step)) return step
      await (this.#watches.get(step.wait) ?? this.#over(step.wait, this.#closed.signal))
    }
    throw new RunnerError('not_ready', 'The runner is closing.')
  }

  async #publishStep(run: RunId, request: RequestId, allowed?: AllowedPush): Promise<PublishResult | null | { wait: string }> {
    const mine = { [label.run]: run }
    const labels = { ...mine, [label.request]: request }
    // The gateway and its log may be gone. Only replay notes belonging to this run.
    const note = async (key: string) => {
      const found = await this.#cluster.find('configmaps', this.#noteName(key))
      if (found && labelsOf(found)[label.run] !== run) throw new RunnerError('not_found', 'No such request.')
      return found
    }
    const saved = await note(`pushed-${request}`)
    if (saved) return pushResult.parse(JSON.parse(saved.data?.value ?? 'null'))
    if (await note(`pushing-${request}`)) {
      const name = this.#name(`push-${request}`)
      return this.#watches.has(name) ? { wait: name } : { result: 'unknown' }
    }
    const ask = (await this.#asked(run)).find((one) => one.id === request)
    if (!ask) throw new RunnerError('not_found', 'No such request.')
    const { url: _url, token: _token, ...rules } = allowed ?? {}
    const hash = createHash('sha256').update(JSON.stringify(rules)).digest('hex').slice(0, 60)
    let commits: string[] | null = null
    for (const pod of await this.#pods({ ...labels, [label.kind]: 'check' })) {
      const name = nameOf(pod)
      if (!isOver(pod)) return { wait: name }
      const result = stateOf(pod)?.terminated?.exitCode === 0 ? await this.#result(name, checkResult) : null
      if (!result) return { result: 'refused', reason: 'The commits could not be checked. Publish less at once.' }
      if (result.result === 'refused') return result
      if (labelsOf(pod)[label.rules] === hash) commits = result.commits
      else if (allowed) await this.#removePod(name)
    }
    if (!allowed) return null
    await this.#mustNotBeStopped(run)
    if (ask.kind !== 'publish') throw new RunnerError('invalid', 'The agent did not ask to publish.')
    if ((await this.#answers(run)).has(request)) throw new RunnerError('conflict', 'This request was already answered.')
    const asked = new Map(ask.branches.map((branch) => [branch.name, branch.commit]))
    if (allowed.repository !== ask.repository || allowed.branches.some(({ name, commit }) => asked.get(name) !== commit)) {
      throw new RunnerError('invalid', 'This allows something the agent did not ask for.')
    }
    for (const kind of ['check', 'push']) {
      if ((await this.#pods({ [label.kind]: kind, [label.run]: run })).some((pod) => !isOver(pod))) {
        throw new RunnerError('conflict', 'This run is already publishing.')
      }
    }
    if (commits) {
      const pod = await this.#push(run, request, allowed, commits)
      return pod ? { wait: pod } : { result: 'unknown' }
    }
    const value = { request, rules }
    mustFit(value)
    const wait = await this.#start('check', {
      program: this.#config.programs.check,
      labels: { ...labels, [label.rules]: hash },
      volumes: {
        '/clean': { name: this.#cleanVolume(run), readOnly: true },
        '/drop': { name: this.#name(`drop-${run}`), readOnly: true },
        '/checked': { name: this.#name(`checked-${run}`) },
      },
      ...withTmp(checkTmp),
      maxMs: this.#config.checkMs,
    }, { value })
    return { wait }
  }

  async answer(run: RunId, request: RequestId, input: Answer) {
    const answer = parse(answerSchema, input)
    parse(idSchema, request)
    await this.#mustExist(run)
    if (!(await this.#asked(run)).some(({ id }) => id === request)) throw new RunnerError('not_found', 'No such request.')
    const first = await this.#note(`answer-${request}`, { [label.run]: run, [label.request]: request }, answer)
    const [gateway] = await this.#running({ [label.kind]: 'gateway', [label.run]: run, [label.request]: 'taken' })
    if (gateway) await this.#deliver(nameOf(gateway), { ...first, id: request })
  }

  async status(run: RunId): Promise<RunStatus> {
    await this.#mustExist(run)
    const [fetch, work] = await Promise.all([this.#stageStatus(run, 'fetch'), this.#stageStatus(run, 'work')])
    return { fetch, work }
  }

  /**
   * The cursor is the time since the pod was made, in milliseconds, and one more than the last where
   * that is not enough. Counting would not do: the start of a long output is not kept.
   */
  async *events(run: RunId, after: Cursor, { follow = true }: { follow?: boolean } = {}): AsyncGenerator<RunnerEvent> {
    parse(cursorSchema, after)
    await this.#mustExist(run)
    const isActive = async () => {
      if (this.#closed.signal.aborted || !(await this.#hasVolume(this.#workVolume(run)))) return false
      const { fetch, work } = await this.status(run)
      return fetch.state === 'running' || work.state === 'running'
    }
    while (true) {
      const began = await this.#began(run, 'work')
      const agent = began && (await this.#cluster.find('pods', began.pod))
      if (agent) {
        const start = Date.parse(agent.metadata.creationTimestamp)
        const read = readerFor(this.#config, labelsOf(agent))
        let cursor = 0
        for await (const { at, text } of this.#cluster.logs(nameOf(agent), { follow, signal: this.#closed.signal })) {
          if (text === null) continue
          for (const output of read(text)) {
            if (!('event' in output)) continue
            cursor = Math.max(cursor + 1, at - start)
            if (cursor > after) yield { cursor, at: new Date(at).toISOString(), ...cut(output.event) }
          }
        }
        // A broken log stream does not mean the agent is done with its tools.
        if (follow && !this.#closed.signal.aborted) await this.#over(nameOf(agent), this.#closed.signal)
        if ((follow || isOver(agent)) && !this.#closed.signal.aborted) {
          const { at, events } = await this.#changes(run, labelsOf(agent)[label.cell])
          for (const event of events) if (++cursor > after) yield { cursor, at, ...cut(event) }
        }
        while (follow && (await isActive())) await sleep(200)
        return
      }
      if (!follow || !(await isActive())) return
      await sleep(200)
    }
  }

  #changes(run: RunId, cell: string) {
    return this.#lock(run, async () => {
      await this.#mustExist(run)
      const key = `changes-${run}`
      const saved = await this.#readNote<{ at: string; events: RunnerEventBody[] }>(key)
      if (saved) return saved
      await this.#closeCell(cell)
      const labels = { [label.run]: run }
      const result = await this.#once('changes', {
        program: this.#config.programs.changes,
        labels,
        volumes: {
          '/work': { name: this.#workVolume(run), readOnly: true },
          '/clean': { name: this.#cleanVolume(run), readOnly: true },
        },
      }, (name) => this.#result(name, changesResult)).catch(() => null)
      const events: RunnerEventBody[] = result
        ? result.filter(({ total }) => total > 0).map((one) => ({ kind: 'files', ...one }))
        : [{ kind: 'message', text: 'The changed files could not be listed.' }]
      return this.#note(key, labels, { at: new Date().toISOString(), events: events.map(cut) })
    })
  }

  async stop(run: RunId) {
    parse(idSchema, run)
    // Under the lock, so that whatever was just starting is seen here and nothing starts after it.
    const running = await this.#lock(run, async () => {
      const mine = { [label.run]: run }
      // This tombstone outlives all resources labelled with the run, even for a delayed first start.
      await this.#note(`stop-${run}`, {}, true)
      for (const pod of await this.#pods({ ...mine, [label.kind]: 'check' })) if (!isOver(pod)) await this.#endPod(nameOf(pod))
      return [
        ...(await this.#active({ ...mine, [label.kind]: 'agent' })),
        ...(await this.#active({ ...mine, [label.kind]: 'fetch' })),
      ]
    })
    await Promise.all(running.map((pod) => this.#endStage(nameOf(pod), labelsOf(pod), { outcome: 'stopped' })))
  }

  async remove(run: RunId) {
    await this.stop(run)
    await this.#lock(run, async () => {
      const mine = { [label.run]: run }
      const pods = await this.#pods(mine)
      const policies = await this.#cluster.list('networkpolicies', this.#own(mine))
      for (const cell of new Set([...pods, ...policies].flatMap((one) => labelsOf(one)[label.cell] ?? []))) await this.#removeCell(cell)
      for (const pod of pods) if (!labelsOf(pod)[label.cell]) await this.#removePod(nameOf(pod))
      for (const account of new Set(pods.flatMap((pod) => labelsOf(pod)[label.account] ?? []))) {
        if (!(await this.#hasNote(`removed-${account}`))) continue
        if ((await this.#pods({ [label.account]: account })).length > 0) continue
        await this.#removeVolume(this.#accountVolume(account))
        await this.#cluster.delete('configmaps', this.#noteName(`removed-${account}`))
      }
      await this.#removeVolume(this.#name(`drop-${run}`))
      await this.#removeVolume(this.#name(`checked-${run}`))
      await this.#removeVolume(this.#cleanVolume(run))
      for (const note of await this.#cluster.list('configmaps', this.#own(mine))) {
        if (nameOf(note) !== this.#noteName(`stop-${run}`)) await this.#cluster.delete('configmaps', nameOf(note))
      }
      // The working files go last: as long as they are there, the run is listed and can be removed again.
      await this.#removeVolume(this.#workVolume(run))
    })
  }

  async list() {
    const claims = await this.#cluster.list('persistentvolumeclaims', this.#own({ [label.kind]: 'work' }))
    return claims.filter(({ metadata }) => !metadata.deletionTimestamp).flatMap((claim) => labelsOf(claim)[label.run] ?? [])
  }

  // Stages

  async #deadline(run: RunId) {
    const claim = await this.#cluster.find('persistentvolumeclaims', this.#workVolume(run))
    const began = Date.parse(claim?.metadata.creationTimestamp ?? '')
    return Number.isFinite(began) ? began + this.#config.limits.totalMs : 0
  }

  #prepareFetch(run: RunId, input: FetchInput) {
    return (isNew: boolean) =>
      this.#newRun(run, isNew, async () => {
        const labels = { [label.run]: run }
        const deadline = await this.#deadline(run)
        mustBeInTime(deadline)
        const totalMs = deadline - Date.now()
        const old = await this.#pods({ ...labels, [label.kind]: 'fetch' })
        const cell = await this.#openCell(labels, [{ name: 'fetch', hosts: [hostOf(input.url)] }], totalMs)
        const pod = await this.#inCell(cell, async () => {
          const name = await this.#start(
            'fetch',
            {
              program: this.#config.programs.fetch,
              labels: cell.labels,
              cell,
              env: { ...this.#proxy(cell, 'fetch'), MAX_BYTES: String(this.#config.maxRepositoryBytes) },
              volumes: { '/clean': { name: this.#cleanVolume(run) } },
              maxMs: totalMs,
            },
            { value: input },
          )
          await this.#begin(run, 'fetch', name)
          return name
        })
        this.#watchFetch(pod, cell.labels)
        for (const one of old) await this.#cluster.delete('pods', nameOf(one))
      })
  }

  #prepareWork(run: RunId, input: WorkInput) {
    const { account, prompt, model } = input
    mustFit({ prompt, turns: this.#config.limits.turns, ...(model && { model }) })
    return (isNew: boolean) =>
      this.#lock(account, async () => {
        await this.#mustBeFree(account)
        const signedOut = () => new RunnerError('not_found', 'This account is not signed in.')
        if (!(await this.#hasAccount(account))) throw signedOut()
        const prepareAccount = async () => {
          const details = await this.#accountDetails(account)
          if (!details) throw signedOut()
          if (details.expiresAt && Date.parse(details.expiresAt) < (isNew ? Date.now() + this.#config.limits.totalMs : await this.#deadline(run))) {
            throw new RunnerError('expires_soon', 'This sign-in ends before the run could be over.')
          }
          // Also before, in case an earlier run could not be cleared up after.
          await this.#clearAccount(account)
        }
        // Takes two pods, one after the other. Meanwhile the pods that never see the account can start.
        const accountReady = prepareAccount()
        accountReady.catch(() => {})
        try {
          await this.#newRun(run, isNew, () => this.#work(run, input, accountReady))
        } finally {
          // Those pods use the account, so it stays locked until they are gone.
          await accountReady.catch(() => {})
        }
      })
  }

  /** The agent starts only once `accountReady` has resolved. If it rejects, everything is taken away again. */
  async #work(run: RunId, { account, prompt, model, publish, issue, canOpen, readOnly }: WorkInput, accountReady: Promise<void>) {
    const { programs, resources, limits } = this.#config
    const name = await this.#agentOf(account)
    const program = agentIn(this.#config, name)
    const commandLimit = { COMMAND_SECONDS: String(Math.max(1, Math.floor((limits.silenceMs * 0.9) / 1000))) }
    const deadline = await this.#deadline(run)
    mustBeInTime(deadline)
    const maxMs = deadline - Date.now()
    const cell = await this.#openCell(
      { [label.run]: run },
      [
        { name: 'agent', hosts: program.hosts },
        { ...toolsAccess(this.#config), dropBox: true },
      ],
      maxMs,
      // Tells this gateway from those that take no requests.
      { [label.request]: 'taken' },
    )
    const pod = await this.#inCell(cell, async () => {
      const token = randomBytes(24).toString('hex')
      const tools = await this.#start('tools', {
        program: programs.tools,
        labels: cell.labels,
        cell,
        env: {
          ...this.#proxy(cell, 'tools'),
          ...commandLimit,
          ...(publish && { BRANCH_PREFIX: publish.prefix, COMMITTER_EMAIL: publish.committerEmail }),
          ...(issue && { ISSUE_TOOLS: '1' }),
          ...(canOpen && { CAN_OPEN: '1' }),
          ...(readOnly && { READ_ONLY: '1' }),
          ...(!program.seesFiles && { NO_FILE_TOOLS: '1' }),
          DROP_BOX: `http://tools:${cell.passwords.tools}@gateway:8080`,
          // Repository code can read this, so it only gets what is needed to check the token.
          TOOLS_TOKEN_SHA256: createHash('sha256').update(token).digest('hex'),
        },
        hosts: { tools: '127.0.0.1' },
        volumes: { '/work': { name: this.#workVolume(run) }, '/clean': { name: this.#cleanVolume(run), readOnly: true } },
        resources: resources.tools,
        withErrors: true,
        maxMs: maxMs + slackMs,
      })
      await accountReady
      return this.#start(
        'agent',
        {
          program: program.programs.agent,
          labels: { ...cell.labels, [label.account]: account, [label.agent]: name },
          cell,
          hosts: { tools: await this.#addressOf(tools) },
          env: { ...this.#proxy(cell, 'agent'), ...commandLimit, TOOLS_TOKEN: token },
          volumes: { ...(program.seesFiles && { '/work': { name: this.#workVolume(run) } }), [program.home]: { name: this.#accountVolume(account) } },
          resources: resources.agent,
          maxMs,
        },
        {
          value: { prompt, turns: limits.turns, ...(model && { model }), ...(readOnly && { readOnly }) },
          // If the pod is gone later, this still says that the run has worked.
          before: (name) => this.#begin(run, 'work', name),
          undo: (name) => this.#cluster.delete('configmaps', this.#noteName(`began-${name}`)),
        },
      )
    })
    this.#watchWork(pod, { ...cell.labels, [label.account]: account })
  }

  /**
   * Creates the run's volumes first if needed, and takes them away again if the start fails. An
   * earlier runner may have stopped between the two, so each is looked for.
   */
  async #newRun(run: RunId, isNew: boolean, start: () => Promise<void>) {
    const { storage } = this.#config
    const labels = { [label.run]: run }
    const hasBegun = async () => Boolean((await this.#began(run, 'fetch')) || (await this.#began(run, 'work')))
    const createVolumes = async () => {
      for (const kind of ['work', 'clean', 'drop', 'checked'] as const) {
        const name = this.#name(`${kind}-${run}`)
        if (await this.#hasVolume(name)) continue
        if (!isNew && (await hasBegun())) throw new RunnerError('conflict', 'The files of this run are gone.')
        await this.#createVolume(name, kind, labels, storage[kind === 'work' ? 'work' : 'clean'])
      }
    }
    if (!isNew) {
      await createVolumes()
      return start()
    }
    try {
      await createVolumes()
      await start()
    } catch (error) {
      // It may have started all the same, just before it was taken away. Then the run says so.
      if (await hasBegun()) throw error
      for (const note of await this.#cluster.list('configmaps', this.#own(labels))) await this.#cluster.delete('configmaps', nameOf(note))
      await this.#removeVolume(this.#name(`drop-${run}`))
      await this.#removeVolume(this.#name(`checked-${run}`))
      await this.#removeVolume(this.#cleanVolume(run))
      await this.#removeVolume(this.#workVolume(run))
      throw error
    }
  }

  async #push(run: RunId, request: RequestId, allowed: AllowedPush, commits: string[]) {
    const value = { request, allowed, commits }
    mustFit(value)
    const { pushMs } = this.#config
    const mine = { [label.run]: run }
    const cell = await this.#openCell(mine, [{ name: 'push', hosts: [hostOf(allowed.url)] }], pushMs)
    try {
      const pod = await this.#inCell(cell, () =>
        this.#start(
          'push',
          {
            name: this.#name(`push-${request}`),
            program: this.#config.programs.push,
            labels: { ...cell.labels, [label.request]: request },
            cell,
            env: this.#proxy(cell, 'push'),
            volumes: {
              '/clean': { name: this.#cleanVolume(run), readOnly: true },
              '/checked': { name: this.#name(`checked-${run}`), readOnly: true },
            },
            ...withTmp(pushTmp),
            maxMs: pushMs,
          },
          {
            value,
            before: async () => void (await this.#note(`pushing-${request}`, mine, true)),
            undo: () => this.#cluster.delete('configmaps', this.#noteName(`pushing-${request}`)),
          },
        ),
      )
      this.#watchPush(pod, cell.labels, Date.now())
      return pod
    } catch (error) {
      if (!(await this.#hasNote(`pushing-${request}`))) throw error
      // It may have started all the same, just before it was taken away.
      console.error('A push could not be started properly:', error instanceof Error ? error.message : 'unknown error')
      await this.#note<PublishResult>(`pushed-${request}`, mine, { result: 'unknown' })
      return null
    }
  }

  async #begin(run: RunId, stage: Stage, pod: string) {
    const began: Began = { pod, at: new Date().toISOString() }
    await this.#note(`began-${pod}`, { [label.run]: run, [label.value]: stage }, began)
  }

  /** The latest time this stage began. */
  async #began(run: RunId, stage: Stage): Promise<Began | null> {
    const notes = await this.#cluster.list('configmaps', this.#own({ [label.run]: run, [label.value]: stage }))
    const all = notes.map((note) => JSON.parse(note.data?.value ?? 'null') as Began)
    return all.sort((a, b) => a.at.localeCompare(b.at)).at(-1) ?? null
  }

  async #stageStatus(run: RunId, stage: Stage): Promise<StageStatus> {
    const began = await this.#began(run, stage)
    if (!began) return { state: 'not_started' }
    const pod = await this.#cluster.find('pods', began.pod)
    const startedAt = stateOf(pod)?.running?.startedAt ?? stateOf(pod)?.terminated?.startedAt ?? began.at
    if (pod && !isOver(pod)) return { state: 'running', startedAt }
    const { end, at } = await this.#stageEnd(began.pod, pod, stage)
    return { state: 'ended', startedAt, endedAt: stateOf(pod)?.terminated?.finishedAt ?? at, end }
  }

  /** How a stage ended, which from then on is known also without its pod. */
  async #stageEnd(name: string, pod: Pod | null, stage: Stage): Promise<Ended<StageEnd>> {
    const noted = await this.#readNote<Ended<StageEnd>>(`end-${name}`)
    if (noted) return noted
    const at = new Date().toISOString()
    if (!pod) return { end: { outcome: 'failed', reason: 'lost', message: 'The container is gone.' }, at }
    return this.#note(`end-${name}`, { [label.run]: labelsOf(pod)[label.run] }, { end: await this.#readEnd(pod, stage), at })
  }

  async #readEnd(pod: Pod, stage: Stage): Promise<StageEnd> {
    const ended = stateOf(pod)?.terminated
    if (stage === 'fetch') {
      const result = await this.#result(nameOf(pod), fetchResult)
      if (result?.ok && ended?.exitCode === 0) return { outcome: 'done' }
      if (result?.ok === false) return { outcome: 'failed', reason: 'error', message: cutText(result.message) }
    } else {
      const read = readerFor(this.#config, labelsOf(pod))
      let end: StageEnd | null = null
      for await (const { text } of this.#cluster.logs(nameOf(pod))) {
        if (text === null) continue
        for (const output of read(text)) if ('end' in output) end = output.end
      }
      if (end) return end
      if (ended?.exitCode === 0) return { outcome: 'done' }
    }
    if (ended?.reason === 'OOMKilled') return { outcome: 'failed', reason: 'error', message: 'The container ran out of memory.' }
    // Ended by the cluster itself, because there was no runner to do it in time.
    if (pod.status.reason === 'DeadlineExceeded') return { outcome: 'timed_out', limit: 'total' }
    // By SIGINT, which the images of the agents ask for, SIGKILL or SIGTERM.
    if (!ended || pod.status.reason || [130, 137, 143].includes(ended.exitCode)) {
      return { outcome: 'failed', reason: 'lost', message: 'The container was ended from outside.' }
    }
    return { outcome: 'failed', reason: 'error', message: `The container ended with code ${ended.exitCode}.` }
  }

  async #endStage(name: string, labels: Labels, end: StageEnd) {
    await this.#note<Ended<StageEnd>>(`end-${name}`, { [label.run]: labels[label.run] }, { end, at: new Date().toISOString() })
    await this.#endPod(name)
    await this.#closeCell(labels[label.cell])
  }

  // Requests of the agent

  /** All that the agent ever asked for and that made sense, oldest first. */
  async #asked(run: RunId): Promise<AgentRequest[]> {
    const requests = new Map<RequestId, AgentRequest>()
    for (const gateway of await this.#pods({ [label.kind]: 'gateway', [label.run]: run, [label.request]: 'taken' })) {
      for (const [id, request] of this.#heard.get(nameOf(gateway)) ?? []) requests.set(id, request)
      for await (const { text } of this.#cluster.logs(nameOf(gateway))) {
        const request = readRequest(text)
        if (request?.ask) requests.set(request.id, { ...request.ask, id: request.id })
      }
    }
    return [...requests.values()]
  }

  async #answers(run: RunId) {
    const notes = await this.#cluster.list('configmaps', this.#own({ [label.kind]: 'note', [label.run]: run }))
    return new Map(
      notes.flatMap((note) => {
        const request = labelsOf(note)[label.request]
        return request ? [[request, JSON.parse(note.data?.value ?? 'null') as Answer] as const] : []
      }),
    )
  }

  async #deliver(gateway: string, answer: GatewayAnswer) {
    try {
      await this.#cluster.write(gateway, `${JSON.stringify(answer)}\n`)
    } catch (error) {
      // If it has ended, there is nobody left to tell.
      const pod = await this.#cluster.find('pods', gateway)
      if (pod && !isOver(pod)) throw error
    }
  }

  /** Remembers what is asked, and turns down what makes no sense, so that it never reaches the API. */
  async #hear(gateway: string, signal: AbortSignal) {
    const heard = new Map<RequestId, AgentRequest>()
    this.#heard.set(gateway, heard)
    for await (const { text } of this.#cluster.logs(gateway, { follow: true, signal })) {
      const request = readRequest(text)
      if (request?.ask) heard.set(request.id, { ...request.ask, id: request.id })
      else if (request) await this.#deliver(gateway, { id: request.id, ok: false, message: 'The request was malformed.' })
    }
  }

  // Watching over pods

  /** Repeats after an error, because the limits must hold also while the cluster has a bad moment. */
  #watch(name: string, cell: string, work: (signal: AbortSignal) => Promise<void>) {
    this.#keepTrying(name, async (signal) => {
      await work(signal)
      if (!this.#closed.signal.aborted) await this.#closeCell(cell)
    })
  }

  #keepTrying(key: string, work: (signal: AbortSignal) => Promise<void>) {
    const trying = (async () => {
      while (!this.#closed.signal.aborted) {
        const round = new AbortController()
        try {
          return await work(AbortSignal.any([this.#closed.signal, round.signal]))
        } catch {
          await sleep(1000, null, { signal: this.#closed.signal }).catch(() => {})
        } finally {
          round.abort()
        }
      }
    })().finally(() => this.#watches.delete(key))
    this.#watches.set(key, trying)
  }

  /** Until the pod ends, or a deadline passes, which can move in the meantime. */
  async #wait(over: Promise<unknown>, deadline: () => number, signal: AbortSignal): Promise<'over' | 'late'> {
    const ended = over.then(() => true)
    ended.catch(() => {})
    while (true) {
      const left = deadline() - Date.now()
      if (left <= 0) return 'late'
      if (await Promise.race([ended, sleep(Math.min(left, 60_000), false, { signal })])) return 'over'
    }
  }

  #over(name: string, signal: AbortSignal) {
    return this.#cluster.until('pods', name, (pod) => !pod || isOver(pod), signal)
  }

  #watchSignIn(name: string, labels: Labels, startedAt: number) {
    this.#watch(name, labels[label.cell], async (signal) => {
      const ends = (async () => {
        const tooMuch = await this.#cluster.printsTooMuch(name, { bytes: maxSignInBytes, lineBytes: maxSignInBytes }, signal)
        if (tooMuch) return this.#endSignIn(name, labels, 'failed')
        await this.#over(name, signal)
      })()
      const how = await this.#wait(ends, () => startedAt + this.#config.limits.signInMs, signal)
      if (how === 'late') await this.#endSignIn(name, labels, 'timed_out')
    })
  }

  #watchFetch(name: string, labels: Labels) {
    this.#watch(name, labels[label.cell], async (signal) => {
      const total = await this.#deadline(labels[label.run])
      const output = this.#cluster.printsTooMuch(name, { bytes: maxFetchOutput, lineBytes: maxLineBytes }, signal, () => {}).then(async (tooMuch) => {
        if (tooMuch) await this.#endStage(name, labels, { outcome: 'failed', reason: 'error', message: 'Git printed too much.' })
        await this.#over(name, signal)
      })
      const how = await this.#wait(output, () => total, signal)
      if (how === 'late') await this.#endStage(name, labels, { outcome: 'timed_out', limit: 'total' })
      await this.#stageEnd(name, await this.#cluster.find('pods', name), 'fetch')
    })
  }

  #watchPush(name: string, labels: Labels, startedAt: number) {
    this.#watch(name, labels[label.cell], async (signal) => {
      const how = await this.#wait(this.#over(name, signal), () => startedAt + this.#config.pushMs, signal)
      if (how === 'late') await this.#endPod(name)
      const request = name.slice(this.#name('push-').length)
      const result = await this.#result(name, pushResult)
      await this.#note<PublishResult>(`pushed-${request}`, { [label.run]: labels[label.run] }, result ?? { result: 'unknown' })
    })
  }

  #watchWork(name: string, labels: Labels) {
    const { limits, maxOutputBytes } = this.#config
    const end = (how: StageEnd) => this.#endStage(name, labels, how)
    this.#watch(name, labels[label.cell], async (signal) => {
      const total = await this.#deadline(labels[label.run])
      const others = await this.#pods({ [label.cell]: labels[label.cell] })
      const gateway = others.find((pod) => labelsOf(pod)[label.kind] === 'gateway')
      const tools = others.find((pod) => labelsOf(pod)[label.kind] === 'tools')
      let last = Date.now()
      const agentEnds = (async () => {
        const tooMuch = await this.#cluster.printsTooMuch(name, { bytes: maxOutputBytes, lineBytes: maxLineBytes }, signal, () => {
          last = Date.now()
        })
        if (tooMuch) return end({ outcome: 'failed', reason: 'error', message: 'The agent printed too much.' })
        await this.#over(name, signal)
      })()
      const othersEnd = (async () => {
        if (!gateway || !tools || isOver(gateway) || isOver(tools)) return
        // Answers that an earlier runner could not pass on.
        for (const [request, answer] of await this.#answers(labels[label.run])) {
          await this.#deliver(nameOf(gateway), { ...answer, id: request })
        }
        await Promise.race([this.#hear(nameOf(gateway), signal), this.#over(nameOf(gateway), signal), this.#over(nameOf(tools), signal)])
      })()
      const deadline = () => Math.min(total, last + limits.silenceMs)
      const how = await this.#wait(Promise.race([agentEnds, othersEnd]), deadline, signal)
      if (signal.aborted) return
      const agent = await this.#cluster.find('pods', name)
      if (agent && !isOver(agent)) {
        const outOfMemory = tools && stateOf(await this.#cluster.find('pods', nameOf(tools)))?.terminated?.reason === 'OOMKilled'
        await end(
          how === 'late'
            ? { outcome: 'timed_out', limit: Date.now() >= total ? 'total' : 'silence' }
            : { outcome: 'failed', reason: 'error', message: `The container that runs commands ${outOfMemory ? 'ran out of memory' : 'has ended'}.` },
        )
      }
      await this.#stageEnd(name, await this.#cluster.find('pods', name), 'work')
      // First, so that repository code is gone whatever becomes of the rest.
      await this.#closeCell(labels[label.cell])
      await this.#clearAfter(labels[label.account])
    })
  }

  async #recover() {
    const pods = await this.#pods({})
    const cells = new Set<string>()
    for (const pod of pods) {
      const labels = labelsOf(pod)
      const kind = labels[label.kind] as Kind
      if (kind === 'check') {
        if (!hasStarted(pod) && (await this.#neverStarted(nameOf(pod)))) await this.#removePod(nameOf(pod))
        else await this.#forget(nameOf(pod))
        continue
      }
      if (!mainKinds.includes(kind)) {
        // Nobody waits for these any more.
        if (['probe', 'account', 'signOut', 'clear', 'changes'].includes(kind)) await this.#cluster.delete('pods', nameOf(pod))
        continue
      }
      // Kubernetes starts a pod when it can, also without a runner. So what may have got its input is
      // watched like any other, and the rest is taken away before that can happen.
      let isKnown = hasStarted(pod) || isOver(pod)
      if (withInput.includes(kind)) {
        // Those that work or push have a note from before they got it.
        const note = kind === 'agent' ? `began-${nameOf(pod)}` : kind === 'push' ? `pushing-${labels[label.request]}` : null
        const neverStarted = !hasStarted(pod) && (await this.#neverStarted(nameOf(pod)))
        // Before the pod goes. If this runner stops here, the next one sees the same again.
        if (neverStarted && note) await this.#cluster.delete('configmaps', this.#noteName(note))
        isKnown = !neverStarted && (note === null || (await this.#hasNote(note)))
        if (hasStarted(pod) || neverStarted) await this.#forget(nameOf(pod))
        // Not before that is known. While the Secret is there, nobody can take the pod for one that never got it.
        else {
          this.#keepTrying(`secret-${nameOf(pod)}`, async (signal) => {
            await this.#cluster.until('pods', nameOf(pod), (found) => !found || hasStarted(found) || isOver(found), signal)
            await this.#cluster.delete('secrets', nameOf(pod))
          })
        }
      }
      if (!isKnown) continue
      cells.add(labels[label.cell])
      const startedAt = Date.parse(stateOf(pod)?.running?.startedAt ?? pod.metadata.creationTimestamp)
      if (kind === 'signIn') this.#watchSignIn(nameOf(pod), labels, startedAt)
      if (kind === 'push') this.#watchPush(nameOf(pod), labels, startedAt)
      if (kind === 'agent') this.#watchWork(nameOf(pod), labels)
      if (kind === 'fetch') {
        if (!(await this.#hasNote(`began-${nameOf(pod)}`))) await this.#begin(labels[label.run], 'fetch', nameOf(pod))
        this.#watchFetch(nameOf(pod), labels)
      }
    }
    // What was being set up when the runner stopped, and what is left of cells whose main pod is gone.
    const others = [...pods, ...(await this.#cluster.list('networkpolicies', this.#own({})))]
    for (const cell of new Set(others.flatMap((one) => labelsOf(one)[label.cell] ?? []))) if (!cells.has(cell)) await this.#removeCell(cell)
  }

  // Accounts

  /** Asks the program once the attempt is really over, and remembers only an answer. */
  async #signedInBy(id: SignInId, account: AccountId): Promise<AccountDetails | null | 'unknown'> {
    // Under the lock, because an attempt that is being ended can still save a sign-in until its pod is over.
    return this.#lock(account, async () => {
      const known = this.#signedIn.get(id)
      if (known !== undefined) return known
      if (!isOver(await this.#signInPod(id))) return 'unknown'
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
    const result = await this.#once(
      'account',
      {
        program: agent.programs.account,
        labels: { [label.account]: account },
        volumes: { [agent.home]: { name: this.#accountVolume(account) } },
      },
      (name) => this.#result(name, accountResult),
    )
    if (!result) throw new Error('The account container did not say whether anyone is signed in.')
    return result.signedIn ? { kind: result.kind, expiresAt: result.expiresAt } : null
  }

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
      if (!(await this.#hasAccount(account))) return
      // If something else has begun, that is not to be disturbed, and the next run clears up first.
      const busy = (await this.#active({ [label.account]: account })).some((pod) => ['agent', 'signIn'].includes(labelsOf(pod)[label.kind]))
      if (!busy) await this.#clearAccount(account)
    })
  }

  /** Two containers renewing the same sign-in is untested, so an account does one thing at a time. */
  async #mustBeFree(account: AccountId) {
    const active = (await this.#active({ [label.account]: account })).map((pod) => labelsOf(pod)[label.kind])
    if (active.includes('agent')) throw new RunnerError('conflict', 'A run is using this account.')
    if (active.includes('signIn')) throw new RunnerError('conflict', 'Someone is signing in to this account.')
  }

  async #signInPod(id: SignInId) {
    parse(idSchema, id)
    const [found] = await this.#pods({ [label.kind]: 'signIn', [label.signIn]: id })
    if (!found) throw new RunnerError('not_found', 'No such sign-in.')
    return found
  }

  async #signInState(pod: Pod) {
    const noted = await this.#readNote<SignInEnd>(`end-${nameOf(pod)}`)
    if (noted) return noted
    if (!isOver(pod)) return 'waiting'
    if (pod.status.reason === 'DeadlineExceeded') return 'timed_out'
    return stateOf(pod)?.terminated?.exitCode === 0 ? 'done' : 'failed'
  }

  async #removeSignIns(account: AccountId) {
    for (const pod of await this.#pods({ [label.kind]: 'signIn', [label.account]: account })) {
      // First, because if what follows fails halfway, the pod that leads here can be gone already.
      this.#signedIn.delete(labelsOf(pod)[label.signIn])
      await this.#removeCell(labelsOf(pod)[label.cell])
      await this.#cluster.delete('configmaps', this.#noteName(`end-${nameOf(pod)}`))
    }
  }

  async #endSignIn(name: string, labels: Labels, end: SignInEnd) {
    const account = labels[label.account]
    // The note shows the end at once. Whoever then wants the account waits here until it is free.
    await this.#lock(account, async () => {
      await this.#note(`end-${name}`, { [label.account]: account }, end)
      await this.#endPod(name)
    })
    await this.#closeCell(labels[label.cell])
  }

  /** Whatever goes wrong must not keep the volume from being deleted afterwards, so nothing is thrown. */
  async #signOut(account: AccountId) {
    let cell: Cell | undefined
    const agentName = await this.#agentOf(account)
    try {
      const agent = agentIn(this.#config, agentName)
      cell = await this.#openCell({ [label.account]: account }, [{ name: 'signOut', hosts: agent.hosts }], signOutMs)
      const name = await this.#start('signOut', {
        program: agent.programs.signOut,
        labels: cell.labels,
        cell,
        env: this.#proxy(cell, 'signOut'),
        volumes: { [agent.home]: { name: this.#accountVolume(account) } },
        withErrors: true,
        maxMs: signOutMs,
      })
      await this.#cluster.printsTooMuch(name, { bytes: maxSignInBytes, lineBytes: maxSignInBytes }, AbortSignal.timeout(signOutMs))
      return await this.#printed(name)
    } catch {
      return `${agentTitles[agentName]} could not sign out by itself.`
    } finally {
      if (cell) await this.#removeCell(cell.id).catch(() => {})
    }
  }

  /** The end of what a sign-in or sign-out printed. */
  async #printed(name: string) {
    let lines = ''
    for await (const { text } of this.#cluster.logs(name)) {
      if (text !== null) lines = `${lines}${text}\n`.slice(-maxSignInText - 1)
    }
    return withoutColors(lines.slice(0, -1))
  }

  // Cells and pods

  async #openCell(
    owner: Labels,
    grants: Access[],
    maxMs: number,
    gatewayLabels: Labels = {},
  ): Promise<Cell> {
    const control = await this.#control()
    const id = randomUUID()
    const labels = { ...owner, [label.cell]: id }
    const passwords = newPasswords(grants)
    const { blockedAddresses, clusterAddresses } = this.#config
    const config: GatewayConfig = {
      // The cluster's own can have public addresses too.
      ...gatewayConfig({ ...this.#config, blockedAddresses: [...blockedAddresses, ...addressesIn(clusterAddresses)] }, grants, passwords),
      ...(control && { control: `${control}:${shutPort}` }),
    }
    const cell: Cell = { id, gateway: '', labels, passwords }
    return this.#inCell(cell, async () => {
      const inside = [{ podSelector: { matchLabels: this.#own({ [label.cell]: id }) } }]
      await this.#cluster.create('networkpolicies', this.#name(`cell-${id}`), this.#labels('network', labels), {
        spec: { ...inside[0], policyTypes: ['Ingress', 'Egress'], ingress: [{ from: inside }], egress: [{ to: inside }] },
      })
      const gateway = await this.#start('gateway', {
        program: { image: this.#config.gatewayImage, command: ['node', '/app/gateway.ts'] },
        labels: { ...labels, ...gatewayLabels },
        ...(grants.some((grant) => grant.dropBox) && { volumes: { '/drop': { name: this.#name(`drop-${owner[label.run]}`) } } }),
        env: { GATEWAY: JSON.stringify(config) },
        stdin: true,
        withErrors: true,
        maxMs: maxMs + 2 * slackMs,
      })
      cell.gateway = await this.#addressOf(gateway)
      for await (const { text } of this.#cluster.logs(gateway, { follow: true, signal: AbortSignal.timeout(30_000) })) {
        if (text === '{"ready":true}') return cell
      }
      throw new RunnerError('not_ready', 'The gateway did not start, or could not reach what the network limits are tested with.')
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

  /** Once the main pod has ended. That one stays, because what it printed is still needed. */
  #closeCell(cell: string) {
    return this.#lock(cell, async () => {
      for (const pod of await this.#pods({ [label.cell]: cell })) {
        if (mainKinds.includes(labelsOf(pod)[label.kind] as Kind)) continue
        // What this gateway printed holds the agent's requests.
        if (labelsOf(pod)[label.request]) await this.#endPod(nameOf(pod))
        else await this.#removePod(nameOf(pod))
      }
      await this.#cluster.delete('networkpolicies', this.#name(`cell-${cell}`))
    })
  }

  #removeCell(cell: string) {
    return this.#lock(cell, async () => {
      await Promise.all((await this.#pods({ [label.cell]: cell })).map((pod) => this.#removePod(nameOf(pod))))
      await this.#cluster.delete('networkpolicies', this.#name(`cell-${cell}`))
    })
  }

  /** Returns once the pod has really ended. */
  async #endPod(name: string) {
    const pod = await this.#cluster.find('pods', name)
    if (!pod || isOver(pod)) return
    // One that never started has no time that could be up.
    if (!hasStarted(pod)) return this.#removePod(name)
    await this.#cluster.endPod(name)
    await this.#over(name, AbortSignal.timeout(60_000))
  }

  async #removePod(name: string) {
    await this.#cluster.delete('pods', name)
    await this.#cluster.gone('pods', name)
  }

  #proxy(cell: Cell, name: string) {
    return proxyEnv(name, cell.passwords[name])
  }

  /** The one place that decides what a pod may do. It passes the *restricted* Pod Security level. */
  #pod(kind: Kind, options: PodOptions, input: string | null, control: string | null) {
    const { gatewayImage, clusterAddresses, allowSharedProcessLimit } = this.#config
    const { program, cell, env = {}, volumes = {}, stdin = false } = options
    const { imagePullPolicy, imagePullSecrets, runtimeClassName, nodeSelector, tolerations } = this.#config.pods
    const role = options.as ?? kind
    const [user, group] = users[role].split(':').map(Number)
    const run = options.labels[label.run]
    const limits = ({ memory, cpus }: Resources, setAside: number) => ({
      requests: { memory: String(setAside), cpu: '100m' },
      limits: { memory: String(memory), cpu: `${Math.round(cpus * 1000)}m` },
    })
    const securityContext = {
      allowPrivilegeEscalation: false,
      privileged: false,
      readOnlyRootFilesystem: true,
      capabilities: { drop: ['ALL'] },
    }
    const wait: WaitConfig = {
      limits: control ? { control: { open: `${control}:${openPort}`, shut: `${control}:${shutPort}` }, shut: clusterAddresses } : null,
      needed: cell ? `${cell.gateway}:8080` : null,
      timeoutMs: waitMs,
    }
    // Without a shell around it, there would be no way to hand over the input or to drop the errors,
    // which Kubernetes mixes into the output.
    const script = `${role === 'tools' && allowSharedProcessLimit ? limitProcesses : ''}exec "$@"${input ? ' < /input/line' : ''}${options.withErrors ? '' : ' 2> /dev/null'}`
    const scratch = { sizeLimit: options.tmpBytes ? String(options.tmpBytes) : kind === 'tools' ? '4Gi' : '1Gi' }
    const names = { ...(cell && { gateway: cell.gateway }), ...options.hosts }
    // A volume can often be used on one node only, so all that share those of a run go to the same.
    const sharesVolumes = run !== undefined && Object.keys(volumes).length > 0
    const together = { [label.run]: run, 'sprout.volumes': 'run' }
    return {
      labels: this.#labels(kind, { ...options.labels, ...(sharesVolumes && together) }),
      spec: {
        restartPolicy: 'Never',
        automountServiceAccountToken: false,
        enableServiceLinks: false,
        hostname: kind.toLowerCase(),
        // Then the program is not the first process, which ignores being asked to end.
        shareProcessNamespace: true,
        terminationGracePeriodSeconds: graceSeconds[kind] ?? 1,
        activeDeadlineSeconds: seconds(options.maxMs + (kind === 'check' ? 0 : slackMs)),
        // Only the gateway looks up names.
        ...(kind !== 'gateway' && { dnsPolicy: 'None', dnsConfig: { nameservers: ['127.0.0.1'] } }),
        hostAliases: Object.entries(names).map(([name, ip]) => ({ ip, hostnames: [name] })),
        ...(options.node && {
          affinity: {
            nodeAffinity: {
              requiredDuringSchedulingIgnoredDuringExecution: {
                nodeSelectorTerms: [{ matchFields: [{ key: 'metadata.name', operator: 'In', values: [options.node] }] }],
              },
            },
          },
        }),
        ...(sharesVolumes && {
          affinity: {
            podAffinity: {
              requiredDuringSchedulingIgnoredDuringExecution: [
                { topologyKey: 'kubernetes.io/hostname', labelSelector: { matchLabels: this.#own(together as Labels) } },
              ],
            },
          },
        }),
        securityContext: {
          // Read the fetch and gateway volumes without granting write access to either.
          ...(kind === 'check' && { supplementalGroups: [3000, 5000] }),
          runAsNonRoot: true,
          runAsUser: user,
          runAsGroup: group,
          seccompProfile: { type: 'RuntimeDefault' },
          // Gives fresh volumes to the group. Who pushes only reads, so it gets the group instead:
          // otherwise all files would change hands, while others use them.
          ...(kind === 'push'
            ? { supplementalGroups: [3000, 7000] }
            : Object.keys(volumes).length > 0 && { fsGroup: group, fsGroupChangePolicy: 'OnRootMismatch' }),
        },
        ...(imagePullSecrets?.length && { imagePullSecrets }),
        ...(runtimeClassName && { runtimeClassName }),
        ...(nodeSelector && { nodeSelector }),
        ...(tolerations?.length && { tolerations }),
        ...(kind !== 'gateway' && {
          initContainers: [
            {
              name: 'wait',
              image: gatewayImage,
              imagePullPolicy,
              command: ['node', '/app/wait.ts'],
              env: [{ name: 'WAIT', value: JSON.stringify(wait) }],
              securityContext,
              resources: limits({ memory: 128 * megabyte, cpus: 0.5 }, 32 * megabyte),
            },
          ],
        }),
        containers: [
          {
            name: 'main',
            image: program.image,
            imagePullPolicy,
            command: ['/bin/sh', '-c', script, 'sh', ...program.command],
            args: [],
            workingDir: volumes['/work'] ? '/work' : '/',
            env: [
              ...Object.entries({ HOME: '/home/run', ...env }).map(([name, value]) => ({ name, value })),
              // The node, which policies often do not keep a pod from.
              ...(kind === 'gateway' ? [{ name: 'HOST_ADDRESS', valueFrom: { fieldRef: { fieldPath: 'status.hostIP' } } }] : []),
            ],
            stdin,
            securityContext,
            // All of it for those that work, or one run could take from another what it was promised.
            resources: limits(options.resources ?? smallJob, options.memorySetAside ?? options.resources?.memory ?? 64 * megabyte),
            volumeMounts: [
              { name: 'tmp', mountPath: '/tmp' },
              { name: 'home', mountPath: '/home/run' },
              ...(input ? [{ name: 'input', mountPath: '/input', readOnly: true }] : []),
              ...Object.entries(volumes).map(([mountPath, { readOnly = false }]) => ({ name: mountPath.slice(1), mountPath, readOnly })),
            ],
          },
        ],
        volumes: [
          { name: 'tmp', emptyDir: scratch },
          { name: 'home', emptyDir: scratch },
          ...(input ? [{ name: 'input', secret: { secretName: input } }] : []),
          ...Object.entries(volumes).map(([path, { name, readOnly = false }]) => ({
            name: path.slice(1),
            persistentVolumeClaim: { claimName: name, readOnly },
          })),
        ],
      },
    }
  }

  /**
   * Returns the pod's name once its program has started. A pod with input cannot start before that is
   * there.
   */
  async #start(kind: Kind, options: PodOptions, input?: Input) {
    const name = options.name ?? this.#name(`${kind.toLowerCase()}-${randomUUID()}`)
    // The gateway is what lets others out, so it does not wait.
    const control = kind === 'gateway' ? null : await this.#control()
    const { labels, spec } = this.#pod(kind, options, input ? name : null, control)
    const deadline = ['tools', 'agent', 'fetch'].includes(kind) ? await this.#deadline(labels[label.run]) : Infinity
    mustBeInTime(deadline)
    const { metadata } = await this.#cluster.create('pods', name, labels, { spec })
    try {
      if (input) {
        mustBeInTime(deadline)
        await input.before?.(name)
        await this.#handOver(name, metadata.uid, labels, { line: `${JSON.stringify(input.value)}\n` })
      }
      await this.#started(name)
    } catch (error) {
      // Giving up on a pod does not mean that it did not start after all.
      if (input && (await this.#neverStarted(name).catch(() => false))) await input.undo?.(name)
      await this.#removePod(name)
      throw error
    }
    if (input) await this.#forget(name)
    return name
  }

  #handOver(pod: string, uid: string, labels: Labels, stringData: Record<string, string>) {
    // It belongs to the pod, so if it is not deleted it goes with that.
    const ownerReferences = [{ apiVersion: 'v1', kind: 'Pod', name: pod, uid }]
    // Immutable, so that the node does not look for it again after that.
    return this.#cluster.create('secrets', pod, labels, { type: 'Opaque', immutable: true, stringData }, { ownerReferences })
  }

  /**
   * Deletes the Secret with what a pod was given, which has the pod's name. The pod keeps it. This
   * goes on for as long as it takes, and the next runner does it for every pod it finds.
   */
  async #forget(pod: string) {
    const forget = () => this.#cluster.delete('secrets', pod)
    try {
      await forget()
    } catch (error) {
      console.error('Could not delete a Secret yet:', error instanceof Error ? error.message : 'unknown error')
      this.#keepTrying(`secret-${pod}`, forget)
    }
  }

  /**
   * Ends a pod whose program may not have started. True only if it certainly never did, and so never
   * got its input. The caller then has to remove the pod, which can still be there.
   */
  async #neverStarted(name: string) {
    const signal = AbortSignal.timeout(60_000)
    const seen = await this.#cluster.find('pods', name)
    if (!seen || hasStarted(seen)) return false
    try {
      // An empty one takes the place of the input. If there is room for it, that was never handed
      // over, or was deleted because the program had started, which then shows. A node can take
      // minutes to end a pod that waits for a Secret, so this is also the only quick way to know.
      await this.#handOver(name, seen.metadata.uid, labelsOf(seen), {})
      const now = await this.#cluster.find('pods', name)
      return now !== null && !hasStarted(now)
    } catch (error) {
      if (!hasStatus(error, 409)) throw error
    }
    while (!signal.aborted) {
      const pod = await this.#cluster.find('pods', name)
      if (!pod || hasStarted(pod)) return false
      if (isOver(pod)) return true
      if (pod.spec.nodeName) {
        // Deleting it would leave nothing to see this by.
        await this.#cluster.endPod(name)
        await this.#over(name, signal).catch((error: Error) => {
          if (!signal.aborted) throw error
        })
        continue
      }
      try {
        // Only as it was seen here, without a node. One of those goes at once.
        await this.#cluster.delete('pods', name, pod)
        return true
      } catch (error) {
        if (!hasStatus(error, 409)) throw error
      }
    }
    return false
  }

  /** The address of the pod that the network limits are tested with. Null if nothing is tested. */
  async #control() {
    if (this.#config.allowUnrestrictedNetwork) return null
    // It can be on its way to another node.
    for (const deadline = Date.now() + 30_000; Date.now() < deadline; await sleep(500)) {
      const found = (await this.#cluster.list('pods', this.#config.control)).find((pod) => isRunning(pod) && !pod.metadata.deletionTimestamp)
      if (found?.status.podIP) return found.status.podIP
    }
    throw new RunnerError('not_ready', 'The pod that the network limits are tested with is not running.')
  }

  async #started(name: string) {
    let latest: Pod | null = null
    const waiting = () => {
      const { reason = '', message } = stateOf(latest)?.waiting ?? {}
      return cannotStart.includes(reason) ? `${reason}: ${message ?? ''}` : null
    }
    const pod = await this.#cluster
      .until(
        'pods',
        name,
        (found) => {
          latest = found
          return !found || hasStarted(found) || isOver(found) || waiting() !== null
        },
        AbortSignal.timeout(startMs),
      )
      .catch((error: Error) => {
        if (error.name !== 'TimeoutError' && error.name !== 'AbortError') throw error
        const reason = latest?.status.conditions?.find(({ type, status }) => type === 'PodScheduled' && status === 'False')?.message
        throw new RunnerError('not_ready', `A pod did not start in time. ${reason ?? ''}`.trim())
      })
    if (pod && hasStarted(pod)) return
    if (pod?.status.initContainerStatuses?.some(({ state }) => state?.terminated?.exitCode)) {
      throw new RunnerError(
        'not_ready',
        "The network limits of a pod did not take effect. Either the cluster's network plugin does not enforce NetworkPolicy, or the gateway cannot be reached.",
      )
    }
    throw new RunnerError('not_ready', `A pod could not start. ${waiting() ?? pod?.status.message ?? 'It is gone.'}`)
  }

  async #addressOf(name: string) {
    const pod = await this.#cluster.until('pods', name, (found) => !found || Boolean(found.status.podIP), AbortSignal.timeout(30_000))
    if (!pod?.status.podIP) throw new Error('A pod has no address.')
    return pod.status.podIP
  }

  /** Runs a small job that can reach nothing to its end, and reads what it printed. */
  async #once<T = void>(kind: Kind, options: Omit<PodOptions, 'maxMs'>, read?: (name: string) => Promise<T>) {
    const name = await this.#start(kind, { ...options, maxMs: 60_000 })
    try {
      const pod = await this.#over(name, AbortSignal.timeout(60_000))
      const code = stateOf(pod)?.terminated?.exitCode
      if (code !== 0) throw new Error(`The ${kind} container ended with code ${code}.`)
      return (await read?.(name)) as T
    } finally {
      await this.#removePod(name)
    }
  }

  /** The last line a program printed, if it has the right shape. */
  async #result<T>(name: string, schema: z.ZodType<T>): Promise<T | null> {
    let last = ''
    for await (const { text } of this.#cluster.logs(name)) last = text ?? ''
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

  /** As with Docker, with another gateway as what is certainly up outside: it is what other runs have. */
  async #probe() {
    const { gatewayImage, agents, resources, clusterAddresses, allowUnrestrictedNetwork } = this.#config
    const kinds = ['agent', 'tools'] as const
    const control = await this.#control()
    if (clusterAddresses.length === 0) return ['The runner does not know an address to test the network limits with.']
    const cells: Cell[] = []
    try {
      const opened = await Promise.allSettled([
        this.#openCell({}, [{ name: 'agent', hosts: agents.claude.hosts }, toolsAccess(this.#config)], slackMs),
        this.#openCell({}, [], slackMs),
      ])
      // Also if the other one failed, so that it is taken away below.
      for (const one of opened) if (one.status === 'fulfilled') cells.push(one.value)
      for (const one of opened) if (one.status === 'rejected') throw one.reason
      const [cell, another] = cells
      const found = await Promise.all(
        kinds.map(async (name) => {
          const probe: ProbeConfig = {
            name,
            password: cell.passwords[name],
            // One that has only a name may well be public.
            forbidden: forbiddenFor(name, this.#config, [`${another.gateway}:8080`, ...clusterAddresses.filter((one) => addressesIn([one]).length > 0)]),
            plain: name === 'tools',
            outside: another.gateway,
            alsoOutside: control ? [...clusterAddresses, `${control}:${shutPort}`] : clusterAddresses,
            unrestricted: allowUnrestrictedNetwork,
            memory: resources[name].memory,
          }
          const pod = await this.#start('probe', {
            as: name,
            program: { image: gatewayImage, command: ['node', '/app/probe.ts'] },
            labels: cell.labels,
            cell,
            env: { PROBE: JSON.stringify(probe) },
            resources: resources[name],
            maxMs: 60_000,
          })
          await this.#over(pod, AbortSignal.timeout(60_000))
          const problems = await this.#result(pod, z.array(z.string()))
          return (problems ?? ['did not finish']).map((problem) => `A test container in place of the ${name} ${problem}.`)
        }),
      )
      return [...found.flat(), ...(await this.#probeProcesses())]
    } catch (error) {
      if (error instanceof RunnerError) return [error.message]
      throw error
    } finally {
      await Promise.all(cells.map(({ id }) => this.#removeCell(id)))
    }
  }

  /**
   * A pod cannot see how many processes it may have. So one starts them until it gets no more. While
   * it keeps those, another of the same user on the same node must still get some, or what stopped the
   * first is a limit that runs share. This says nothing about other nodes.
   */
  async #probeProcesses() {
    if (this.#config.allowSharedProcessLimit) return []
    const advice = 'Set podPidsLimit on every node that runs agents, or accept this with agents.pods.allowSharedProcessLimit.'
    const options = (count: number): PodOptions => ({
      program: { image: this.#config.gatewayImage, command: ['sh', '-c', `${startProcesses(count)}${count === maxPodProcesses ? '\nread -r x <&3' : ''}`] },
      labels: {},
      resources: { memory: 2048 * megabyte, cpus: 1 },
      memorySetAside: 64 * megabyte,
      maxMs: 120_000,
    })
    const read = async (name: string) => {
      const lines: (string | null)[] = []
      for await (const { text } of this.#cluster.logs(name, { follow: true, signal: AbortSignal.timeout(60_000) })) {
        lines.push(text)
        if (text === 'full') return lines
      }
      return null
    }
    const first = await this.#start('probe', options(maxPodProcesses))
    try {
      const lines = await read(first)
      if (!lines) return ['The test of the limit on processes did not finish.']
      if (lines.includes('all')) return [`Nothing keeps a single pod from starting ${maxPodProcesses} processes. ${advice}`]
      const node = (await this.#cluster.find('pods', first))?.spec.nodeName
      const second = await this.#start('probe', { ...options(64), node }).catch((error: Error) => error)
      if (second instanceof Error) return [`While one pod had used up its processes, another did not start. ${advice}`]
      try {
        const others = await read(second)
        const held = await this.#cluster.find('pods', first)
        if (!others || !held || isOver(held)) return ['The test of the limit on processes did not finish.']
        // Too low a limit for the user could be what stopped the first.
        if (!others.includes('all') || lines.includes('user')) return [`Pods share a limit on processes. ${advice}`]
        return []
      } finally {
        await this.#removePod(second)
      }
    } finally {
      await this.#removePod(first)
    }
  }

  // Names, labels and notes

  #name(rest: string) {
    return `${this.#config.name}-${rest}`
  }

  #labels(kind: Kind | 'network' | 'work' | 'clean' | 'drop' | 'checked' | 'account' | 'note', labels: Labels): Labels {
    return { ...labels, [label.installation]: this.#config.name, [label.kind]: kind }
  }

  #own(labels: Labels): Labels {
    return { ...labels, [label.installation]: this.#config.name }
  }

  #pods(labels: Labels) {
    return this.#cluster.list('pods', this.#own(labels))
  }

  /** Also those that wait to start, because the cluster can still start them at any time. */
  async #active(labels: Labels) {
    return (await this.#pods(labels)).filter((pod) => !isOver(pod))
  }

  async #running(labels: Labels) {
    return (await this.#pods(labels)).filter(isRunning)
  }

  #workVolume(run: RunId) {
    return this.#name(`work-${run}`)
  }

  #cleanVolume(run: RunId) {
    return this.#name(`clean-${run}`)
  }

  #accountVolume(account: AccountId) {
    return this.#name(`account-${account}`)
  }

  #noteName(key: string) {
    return this.#name(`note-${key}`)
  }

  async #hasVolume(name: string) {
    const claim = await this.#cluster.find('persistentvolumeclaims', name)
    return claim !== null && !claim.metadata.deletionTimestamp
  }

  async #hasAccount(account: AccountId) {
    return (await this.#hasVolume(this.#accountVolume(account))) && !(await this.#hasNote(`removed-${account}`))
  }

  /** Which program an account is for. Those from before there were several have no label. */
  async #agentOf(account: AccountId) {
    const volume = await this.#cluster.find('persistentvolumeclaims', this.#accountVolume(account))
    return agentNamed(volume && labelsOf(volume))
  }

  async #createVolume(name: string, kind: 'work' | 'clean' | 'drop' | 'checked' | 'account', labels: Labels, size: string) {
    // One of the same name can still be on its way out.
    await this.#cluster.until('persistentvolumeclaims', name, (found) => !found?.metadata.deletionTimestamp, AbortSignal.timeout(60_000))
    const { className } = this.#config.storage
    await this.#cluster.create('persistentvolumeclaims', name, this.#labels(kind, labels), {
      spec: { accessModes: ['ReadWriteOnce'], resources: { requests: { storage: size } }, ...(className && { storageClassName: className }) },
    })
  }

  async #removeVolume(name: string) {
    await this.#cluster.delete('persistentvolumeclaims', name)
    await this.#cluster.gone('persistentvolumeclaims', name)
  }

  /** Returns what the note says: this value, or that of an earlier note. */
  async #note<T>(key: string, labels: Labels, value: T): Promise<T> {
    try {
      await this.#cluster.create('configmaps', this.#noteName(key), this.#labels('note', labels), { data: { value: JSON.stringify(value) } })
      return value
    } catch (error) {
      if (!hasStatus(error, 409)) throw error
      return (await this.#readNote<T>(key)) ?? value
    }
  }

  async #readNote<T>(key: string): Promise<T | null> {
    const note = await this.#cluster.find('configmaps', this.#noteName(key))
    return note && (JSON.parse(note.data?.value ?? 'null') as T)
  }

  async #hasNote(key: string) {
    return (await this.#cluster.find('configmaps', this.#noteName(key))) !== null
  }

  async #mustExist(run: RunId) {
    parse(idSchema, run)
    if (!(await this.#hasVolume(this.#workVolume(run)))) throw new RunnerError('not_found', 'No such run.')
  }

  #isStopped(run: RunId) {
    return this.#hasNote(`stop-${run}`)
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

function mustFit(input: object) {
  if (Buffer.byteLength(JSON.stringify(input)) > maxInputBytes) throw new RunnerError('invalid', 'This is too long.')
}
