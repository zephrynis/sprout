/** What becomes of a code after it was sent to Claude Code. */

/**
 * - `checking`: the program has not said anything since.
 * - `answered`: it has, but not yet ended. What it said can be that it worked, that it did not, or a question,
 *   and only the runner can tell, by asking the program who is signed in. So this is no error. If it did not
 *   work, the attempt ends or the program asks again.
 */
export type CodeState = 'none' | 'checking' | 'answered'

/** `sentAt` is what the program had printed when the code was sent, or null if none was. */
export function codeState(isSending: boolean, sentAt: string | null, output: string): CodeState {
  if (isSending) return 'checking'
  if (sentAt === null) return 'none'
  return sentAt === output ? 'checking' : 'answered'
}

export const CODE_STATUS: Record<CodeState, string> = {
  none: '',
  checking: 'Claude Code is checking the code…',
  answered: 'Claude Code has answered. Checking whether you are signed in… If it asks for the code again, paste a new one.',
}
