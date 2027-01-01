/** What a program that signs someone in waits for, and what becomes of a code or a key after it was sent there. */

/**
 * - `code`: one that the page behind `address` shows, to be pasted here.
 * - `approval`: the other way round. `code` is entered on that page, and nothing here.
 * - `key`: one of an API.
 */
type Wait = { kind: 'nothing' | 'code' | 'approval' | 'key'; address?: string; code?: string }

/** Only what the program printed tells, because that is all that is known about an attempt. */
export function waitsFor(agent: 'claude' | 'codex', output: string): Wait {
  const address = /https:\/\/\S+/.exec(output)?.[0]
  if (agent === 'claude') return { kind: address ? 'code' : 'nothing', address }
  // Said by the runner's `codex/api-key.ts`.
  if (output.startsWith('Waiting for a key')) return { kind: 'key' }
  return { kind: address ? 'approval' : 'nothing', address, code: /^\s*([A-Z0-9]{4,}-[A-Z0-9]{4,})\s*$/m.exec(output)?.[1] }
}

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

export const codeStatus = (state: CodeState, title: string, isKey = false) =>
  ({
    none: '',
    checking: isKey ? `${title} is saving the key…` : `${title} is checking the code…`,
    answered: isKey
      ? `${title} has answered. Checking whether it saved the key…`
      : `${title} has answered. Checking whether you are signed in… If it asks for the code again, paste a new one.`,
  })[state]
