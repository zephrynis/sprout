/**
 * Turns what `claude -p --output-format stream-json` prints into a run's events and its end. Checked
 * against version 2.1.357.
 *
 * The files it says it edited are left out: commands change files too, so that list comes from git.
 * How a run ended is put in words of our own, because Claude Code's can quote the code.
 */
import type { AgentOutput } from '../docker/docker.ts'
import { maxEventText } from '../runner.ts'
import { clean } from './redact.ts'

interface Block {
  type?: string
  text?: string
  id?: string
  name?: string
  input?: { command?: unknown; branches?: unknown; body?: unknown; status?: unknown; repository?: unknown }
  tool_use_id?: string
  content?: string | { text?: string }[]
}

interface Entry {
  type?: string
  subtype?: string
  message?: { content?: Block[] | string }
  error?: string
  is_error?: boolean
  terminal_reason?: string
  api_error?: string
  api_error_status?: number | null
  rate_limit_info?: { status?: string; resetsAt?: number }
}

const runTool = 'mcp__sprout_tools__run'
const openTool = 'mcp__sprout_tools__open'
const publishTool = 'mcp__sprout_tools__publish'
const issueTools = ['comment', 'read_comments', 'set_status'].map((tool) => `mcp__sprout_tools__${tool}`)

/** What the log shows for a use of a tool that has a result to show, or null. */
function commandOf({ name, input }: Block) {
  if (name === runTool) return String(input?.command ?? '')
  if (name && issueTools.includes(name)) {
    return [name.slice('mcp__sprout_tools__'.length), ...[input?.body, input?.status].filter((value) => typeof value === 'string')].join(' ')
  }
  if (name === openTool) return `open ${String(input?.repository ?? '')}`
  if (name !== publishTool) return null
  const branches = Array.isArray(input?.branches) ? (input.branches as ({ name?: unknown } | null)[]) : []
  const where = input?.repository ? ['in', String(input.repository)] : []
  return ['publish', ...branches.map((branch) => String(branch?.name ?? '')), ...where].join(' ')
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

/** A new one for each reading of the output from its start: a command and its result are on separate lines. */
export function claudeReader() {
  const commands = new Map<string, string>()
  let lastError: string | undefined
  let resetsAt: string | null = null

  function readBlock(block: Block, isAgent: boolean): AgentOutput[] {
    // Claude Code also puts words of its own in the user's mouth, such as that someone interrupted it.
    if (block.type === 'text' && isAgent && block.text?.trim()) return pieces(clean(block.text)).map((text) => ({ event: { kind: 'message', text } }))
    const used = block.type === 'tool_use' ? commandOf(block) : null
    if (used !== null && block.id) commands.set(block.id, used)
    const command = block.type === 'tool_result' ? commands.get(block.tool_use_id ?? '') : undefined
    if (command === undefined) return []
    commands.delete(block.tool_use_id!)
    const text = typeof block.content === 'string' ? block.content : (block.content ?? []).map((part) => part.text ?? '').join('\n')
    // As the command server words it. Anything else means that the command never ran, or that this is not that server's answer.
    // Claude Code drops the line break at the end if there was no output.
    const [, code, output = ''] = /^Exit code: (\d{1,3})(?:\n(.*))?$/s.exec(text) ?? [null, '1', text]
    // Before the runner keeps only the end of a long one, which could begin in the middle of a key.
    return [{ event: { kind: 'command', command: clean(command), exitCode: Number(code), output: clean(output) } }]
  }

  function readEnd(entry: Entry): AgentOutput[] {
    if (entry.terminal_reason === 'max_turns' || entry.subtype === 'error_max_turns') return [{ end: { outcome: 'timed_out', limit: 'turns' } }]
    if (!entry.is_error) return []
    const failed = (reason: 'error' | 'signed_out', message: string): AgentOutput[] => [{ end: { outcome: 'failed', reason, message } }]
    if (entry.api_error === 'usage_limit_reached') {
      return [{ end: { outcome: 'failed', reason: 'usage_limit', message: "Claude's usage limit was reached.", resetsAt } }]
    }
    if (entry.api_error_status === 401 || lastError === 'authentication_failed') {
      return failed('signed_out', 'Anthropic no longer accepts this sign-in to Claude Code.')
    }
    const status = Number(entry.api_error_status)
    return failed('error', status ? `Anthropic's API answered with an error (${status}).` : 'Claude Code ended with an error.')
  }

  return (line: string): AgentOutput[] => {
    let entry: Entry | null
    try {
      entry = JSON.parse(line) as Entry | null
    } catch {
      return []
    }
    if (entry?.type === 'rate_limit_event' && entry.rate_limit_info?.status === 'rejected') {
      const { resetsAt: seconds } = entry.rate_limit_info
      resetsAt = typeof seconds === 'number' && seconds > 0 && seconds < 1e11 ? new Date(seconds * 1000).toISOString() : null
    }
    if (entry?.type === 'assistant') lastError = entry.error
    if (entry?.type === 'result') return readEnd(entry)
    const isAgent = entry?.type === 'assistant'
    const content = isAgent || entry?.type === 'user' ? entry?.message?.content : null
    return Array.isArray(content) ? content.flatMap((block) => readBlock(block, isAgent)) : []
  }
}
