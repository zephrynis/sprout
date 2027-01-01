/** How what an agent said and did becomes events of a run, whichever program it is. */
import { clean } from './claude/redact.ts'
import type { AgentOutput } from './docker/docker.ts'
import { maxEventText } from './runner.ts'

export interface ToolInput {
  command?: unknown
  branches?: unknown
  body?: unknown
  status?: unknown
  repository?: unknown
}

/** What the log shows for a use of one of the command server's tools that has a result to show, or null. */
export function commandOf(tool: string, input?: ToolInput) {
  switch (tool) {
    case 'run':
      return String(input?.command ?? '')
    case 'comment':
    case 'read_comments':
    case 'set_status':
      return [tool, ...[input?.body, input?.status].filter((value) => typeof value === 'string')].join(' ')
    case 'open':
      return `open ${String(input?.repository ?? '')}`
    case 'publish': {
      const branches = Array.isArray(input?.branches) ? (input.branches as ({ name?: unknown } | null)[]) : []
      const where = input?.repository ? ['in', String(input.repository)] : []
      return ['publish', ...branches.map((branch) => String(branch?.name ?? '')), ...where].join(' ')
    }
    default:
      return null
  }
}

/**
 * A long message becomes several events, because each keeps only so much. Put together again they are
 * exactly the text. Secrets have to be hidden before, because nobody recognizes one in two parts. After a line where there is one, so that they can be read on their own as well.
 */
function pieces(text: string) {
  const all: string[] = []
  let left = text
  while (left.length > maxEventText) {
    const line = left.lastIndexOf('\n', maxEventText - 1) + 1
    let end = line > maxEventText / 2 ? line : maxEventText
    // Not between the two halves of one character.
    if (/[\uD800-\uDBFF]/.test(left[end - 1])) end--
    all.push(left.slice(0, end))
    left = left.slice(end)
  }
  return [...all, left]
}

export const messageEvents = (text: string): AgentOutput[] => pieces(clean(text)).map((piece) => ({ event: { kind: 'message', text: piece } }))

/** `text` is the whole answer of the command server. */
export function commandEvent(command: string, text: string): AgentOutput {
  // As the command server words it. Anything else means that the command never ran, or that this is not that server's answer.
  // Claude Code drops the line break at the end if there was no output.
  const [, code, output = ''] = /^Exit code: (\d{1,3})(?:\n(.*))?$/s.exec(text) ?? [null, '1', text]
  // Before the runner keeps only the end of a long one, which could begin in the middle of a key.
  return { event: { kind: 'command', command: clean(command), exitCode: Number(code), output: clean(output) } }
}
