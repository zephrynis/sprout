/**
 * Turns what `codex exec --json` prints into a run's events and its end. Checked against version 0.180.0.
 * `work.ts` adds the last line itself if there is something Codex does not say.
 *
 * How a run ended is put in words of our own, because Codex can quote what the API answered.
 */
import type { AgentOutput } from '../docker/docker.ts'
import { type ToolInput, commandEvent, commandOf, messageEvents } from '../events.ts'
import type { OwnEnd } from './work.ts'

interface Entry {
  type?: string
  /** Of `sprout.end`. */
  reason?: OwnEnd
  error?: { message?: string } | null
  item?: {
    type?: string
    text?: string
    server?: string
    tool?: string
    arguments?: ToolInput | null
    result?: { content?: ({ text?: string } | null)[] } | null
    error?: { message?: string } | null
  } | null
}

const failed = (reason: 'error' | 'signed_out', message: string): AgentOutput[] => [{ end: { outcome: 'failed', reason, message } }]
const signedOut = () => failed('signed_out', 'OpenAI no longer accepts this sign-in to Codex.')

/** Such as "try again at Dec 28th, 2027 1:20 PM.", in the time of the container, which is UTC. Without a date it could be any day. */
function resetIn(message: string) {
  const [, day, time] = /try again at (\w{3} \d{1,2})(?:st|nd|rd|th)?(, \d{4} \d{1,2}:\d{2} [AP]M)/i.exec(message) ?? []
  const at = Date.parse(`${day}${time} UTC`)
  return Number.isNaN(at) ? null : new Date(at).toISOString()
}

function readFailure(message: string): AgentOutput[] {
  if (/usage limit|quota exceeded/i.test(message)) {
    return [{ end: { outcome: 'failed', reason: 'usage_limit', message: 'The usage limit at OpenAI was reached.', resetsAt: resetIn(message) } }]
  }
  if (/\b401 Unauthorized\b|log ?out and sign in again/i.test(message)) return signedOut()
  const [, status] = /unexpected status (\d{3})\b/.exec(message) ?? []
  if (status) return failed('error', `OpenAI's API answered with an error (${status}).`)
  if (/\bmodel\b.{0,200}\b(not supported|not exist|not found|not have access)/is.test(message)) return failed('error', 'OpenAI does not offer this model to this account.')
  return failed('error', 'Codex ended with an error.')
}

export function codexReader() {
  return (line: string): AgentOutput[] => {
    let entry: Entry | null
    try {
      entry = JSON.parse(line) as Entry | null
    } catch {
      return []
    }
    if (entry?.type === 'sprout.end') return entry.reason === 'turns' ? [{ end: { outcome: 'timed_out', limit: 'turns' } }] : signedOut()
    // It also reports errors after which it tries again. This is the last one.
    if (entry?.type === 'turn.failed') return readFailure(String(entry.error?.message ?? ''))
    const item = entry?.type === 'item.completed' ? entry.item : null
    if (item?.type === 'agent_message' && item.text?.trim()) return messageEvents(item.text)
    if (item?.type !== 'mcp_tool_call' || item.server !== 'sprout_tools') return []
    const command = commandOf(item.tool ?? '', item.arguments ?? {})
    if (command === null) return []
    const content = Array.isArray(item.result?.content) ? item.result.content : null
    return [commandEvent(command, content?.map((part) => part?.text ?? '').join('\n') ?? String(item.error?.message ?? ''))]
  }
}
