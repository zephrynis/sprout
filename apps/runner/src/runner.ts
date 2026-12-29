/**
 * What every runner backend does. See docs/agents-design.md, section 3.
 * src/test/contract.ts holds the tests that each backend must pass.
 *
 * Refusals are RunnerErrors. Times are ISO strings, because all of this will cross a network.
 */
import type { AgentAsk, AgentName, AllowedPush, Answer, SignInMethod, StageInput } from './input.ts'

export type { AgentAsk, AgentName, AllowedPush, Answer, FetchInput, SignInMethod, StageInput, WorkInput } from './input.ts'

export type RunId = string
/** The random `volume_id` of an account, not the person's own id. */
export type AccountId = string
export type SignInId = string
export type RequestId = string
/** The `cursor` of the last event already seen. 0 means from the start. */
export type Cursor = number
export type Stage = keyof StageInput

export interface Runner {
  /** Whether work can start here. The real backends include a network test. */
  check(): Promise<{ ready: boolean; problems: string[] }>
  /**
   * Someone is probably about to start something. Begins the check if the last one no longer counts, and does
   * not wait for it. Whatever then starts still waits until it has ended well.
   */
  prepare(): Promise<void>
  /** Which programs the operator has installed. */
  agents(): Promise<InstalledAgent[]>

  /**
   * Lets a person sign in to the agent's own program. One attempt at a time for each account. The first
   * one decides which program the account is for, until it is removed.
   */
  startSignIn(account: AccountId, method: SignInMethod, agent?: AgentName): Promise<SignInId>
  signIn(id: SignInId): Promise<SignInStatus>
  /** Passes the code straight to the program. It is not kept, logged or shown. */
  enterCode(id: SignInId, code: string): Promise<void>
  /** Does nothing if the attempt has ended. It may have succeeded just before, which `signIn` then says. */
  cancelSignIn(id: SignInId): Promise<void>
  /** Who the program says is signed in, or null. For when the attempt itself is no longer known. */
  account(account: AccountId): Promise<AccountDetails | null>
  /**
   * Signs out and deletes the volume, also if signing out fails. Refused while a run uses it. Does
   * nothing if there is none. Returns what the program printed, which can say whether its maker
   * confirmed that the sign-in has ended.
   */
  removeAccount(account: AccountId): Promise<{ output: string }>

  /**
   * Returns once the stage has started. A run has one work stage, ever. It can fetch any number
   * of times, one after the other, also while work goes on: that is how `open` and `sync` are met.
   * Refused once the run was stopped or removed, or its time is over, also if that happens on the way.
   */
  startStage<S extends Stage>(run: RunId, stage: S, input: StageInput[S]): Promise<void>

  /** What the agent asks for and has no answer to yet, oldest first. Empty once the run is stopped. */
  requests(run: RunId): Promise<AgentRequest[]>
  /**
   * Checks and pushes the commits of one publish request. Each request is pushed at most once:
   * asking again gives the first result, so a caller that lost the answer can get it back, even
   * after a stop. The agent hears nothing until `answer`.
   */
  publish(run: RunId, request: RequestId, allowed: AllowedPush): Promise<PublishResult>
  /**
   * How `publish` ended for this request, for a caller that no longer knows what it had allowed. Waits
   * for one that is under way, and starts nothing. Null if nothing was ever sent and nothing refused:
   * then the request can be decided on anew.
   */
  published(run: RunId, request: RequestId): Promise<PublishResult | null>
  /** The first answer counts. Later ones do nothing. */
  answer(run: RunId, request: RequestId, answer: Answer): Promise<void>

  status(run: RunId): Promise<RunStatus>
  /**
   * Everything after the cursor, then new events as they come. Ends when no stage is running. Without
   * `follow` it ends with what is there now. Once `status` says that the work has ended, that is all.
   */
  events(run: RunId, after: Cursor, options?: { follow?: boolean }): AsyncIterable<RunnerEvent>

  /**
   * From this call on nothing more starts or is published, and then the containers are ended.
   * A push already under way may still finish. An unknown run can never start after this, because
   * its first start may only be late.
   */
  stop(run: RunId): Promise<void>
  /** Stops the run and deletes all that is left of it, except that it was stopped: it can never start again. */
  remove(run: RunId): Promise<void>
  /** Every run that has not been removed, for tidying up after a restart. */
  list(): Promise<RunId[]>
}

export interface InstalledAgent {
  name: AgentName
  /** Models to suggest. The program takes others, too. */
  models: string[]
}

export type SignInStatus = {
  /** What the program printed, to be shown as plain text. */
  output: string
} & (
  | { state: 'waiting' }
  /** The program says that someone is signed in, however the attempt ended. */
  | { state: 'done'; account: AccountDetails }
  /** The program was asked afterwards, and nobody is signed in. */
  | { state: 'failed' | 'cancelled' | 'timed_out' }
  /** The attempt has ended, but the program could not be asked. A sign-in may be there. Ask again. */
  | { state: 'unknown' }
)

/** All that Sprout may know about a sign-in. */
export interface AccountDetails {
  /** As the program names it, such as a subscription or API billing. */
  kind: string
  /** When the sign-in ends, if known. */
  expiresAt: string | null
}

export type AgentRequest = AgentAsk & { id: RequestId }

export type PublishResult =
  | { result: 'pushed'; branches: { name: string; before: string | null; after: string; rewritten: boolean }[] }
  /** Nothing was pushed. The reason is written for the agent. */
  | { result: 'refused'; reason: string }
  /** It may or may not have arrived. Look at the branches before doing anything else. */
  | { result: 'unknown' }

/** The fetch stage shown is the latest one. */
export type RunStatus = Record<Stage, StageStatus>

export type StageStatus =
  | { state: 'not_started' }
  | { state: 'running'; startedAt: string }
  | { state: 'ended'; startedAt: string; endedAt: string; end: StageEnd }

/** The messages are the runner's own words. They quote neither the code nor what a program printed. */
export type StageEnd =
  | { outcome: 'done' | 'stopped' }
  | { outcome: 'timed_out'; limit: 'total' | 'silence' | 'turns' }
  /** `lost`: the container is gone, for example because the host restarted. */
  | { outcome: 'failed'; reason: 'error' | 'signed_out' | 'lost'; message: string }
  | { outcome: 'failed'; reason: 'usage_limit'; message: string; resetsAt: string | null }

/** Something the work stage did. All text in it is hostile, and can contain private code. */
export type RunnerEvent = { cursor: Cursor; at: string } & RunnerEventBody

export type RunnerEventBody =
  | { kind: 'message'; text: string }
  /** Reported by the command server, which runs beside repository code and could lie. */
  | { kind: 'command'; command: string; exitCode: number; output: string }
  /**
   * Every file that differs from the starting commit, once the work has ended. This comes from git,
   * not from what the agent says it edited, because commands change files too. `total` counts those left out.
   */
  | { kind: 'files'; repository: string; files: string[]; total: number }

/** Set by the operator in the runner's configuration, never by a call. */
export interface Limits {
  /** For the whole run, from the start of its first stage, whatever happens in between. */
  totalMs: number
  /** One command may take nine tenths of this. That needs its own end, because an agent is not silent while it waits. */
  silenceMs: number
  signInMs: number
  /** How often the agent may ask the model. The in-memory runner does not count them. */
  turns: number
}

export const defaultLimits: Limits = {
  totalMs: 60 * 60_000,
  silenceMs: 10 * 60_000,
  signInMs: 10 * 60_000,
  turns: 200,
}

/** The most characters kept of one text in an event. */
export const maxEventText = 4000

/** The most files named in an event. */
export const maxEventFiles = 1000

/** The end of a long text, because that is where a command says what went wrong. */
export const cutText = (text: string) => (text.length > maxEventText ? `…${text.slice(1 - maxEventText)}` : text)
