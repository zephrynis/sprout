/**
 * Turns what `claude -p --output-format stream-json` prints into a run's events and its end. Checked
 * against version 2.1.357.
 *
 * The files it says it edited are left out: commands change files too, so that list comes from git.
 * How a run ended is put in words of our own, because Claude Code's can quote the code.
 */
import type { AgentOutput } from '../docker/docker.ts'
import { type ToolInput, commandEvent, commandOf, messageEvents } from '../events.ts'

interface Block {
  type?: string
  text?: string
  id?: string
  name?: string
  input?: ToolInput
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

/** How Claude Code names what the command server offers. */
const prefix = 'mcp__sprout_tools__'

/** A new one for each reading of the output from its start: a command and its result are on separate lines. */
export function claudeReader() {
  const commands = new Map<string, string>()
  let lastError: string | undefined
  let resetsAt: string | null = null

  function readBlock(block: Block, isAgent: boolean): AgentOutput[] {
    // Claude Code also puts words of its own in the user's mouth, such as that someone interrupted it.
    if (block.type === 'text' && isAgent && block.text?.trim()) return messageEvents(block.text)
    const used = block.type === 'tool_use' && block.name?.startsWith(prefix) ? commandOf(block.name.slice(prefix.length), block.input) : null
    if (used !== null && block.id) commands.set(block.id, used)
    const command = block.type === 'tool_result' ? commands.get(block.tool_use_id ?? '') : undefined
    if (command === undefined) return []
    commands.delete(block.tool_use_id!)
    const text = typeof block.content === 'string' ? block.content : (block.content ?? []).map((part) => part.text ?? '').join('\n')
    return [commandEvent(command, text)]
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
