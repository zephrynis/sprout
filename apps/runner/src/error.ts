export type RunnerErrorCode =
  /** The input does not pass the checks in input.ts, or does not fit the request it is for. */
  | 'invalid'
  /** No such run, request, sign-in or account. */
  | 'not_found'
  /** Something else is in the way, such as another run using the same account. */
  | 'conflict'
  /** The sign-in ends before a run could be over. */
  | 'expires_soon'
  /** The time that the whole run may take is over. */
  | 'timed_out'
  /** The run was stopped, so nothing more may start or be published. */
  | 'stopped'
  /** `check()` reports problems. Nothing starts until they are solved. */
  | 'not_ready'

/** Why the runner refused a call. The message never contains a token or a sign-in code. */
export class RunnerError extends Error {
  readonly code: RunnerErrorCode

  constructor(code: RunnerErrorCode, message: string) {
    super(message)
    this.name = 'RunnerError'
    this.code = code
  }
}
