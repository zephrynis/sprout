/** Lines as Codex 0.180.0 printed them, cut to the fields that matter. codex.test.ts runs the program itself. */
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { Readable } from 'node:stream'
import { test } from 'node:test'
import { codexReader } from '../codex/output.ts'
import { eachLine, turnCounter } from '../codex/work.ts'
import { withoutColors } from '../docker/docker.ts'
import { maxEventText } from '../runner.ts'

const read = (...entries: unknown[]) => {
  const reader = codexReader()
  return entries.flatMap((entry) => reader(typeof entry === 'string' ? entry : JSON.stringify(entry)))
}
const done = (item: object) => ({ type: 'item.completed', item })
const say = (text: string) => done({ type: 'agent_message', text })
const use = (tool: string, args: object, text: string | null, more: object = {}) =>
  done({ type: 'mcp_tool_call', server: 'sprout_tools', tool, arguments: args, result: text === null ? null : { content: [{ type: 'text', text }] }, ...more })

test('reads what was said and which commands ran', () => {
  assert.deepEqual(
    read(
      { type: 'thread.started', thread_id: 'x' },
      { type: 'item.started', item: { type: 'mcp_tool_call', server: 'sprout_tools', tool: 'run', arguments: { command: 'ls' } } },
      use('run', { command: 'ls' }, 'Exit code: 0\none\ntwo'),
      done({ type: 'tool_call', tool: 'exec' }),
      done({ type: 'error', message: 'A warning.' }),
      say('First.'),
      say(' '),
      use('comment', { body: 'I begin.' }, 'Exit code: 0\nposted'),
      use('publish', { branches: [{ name: 'fix' }] }, 'Exit code: 1\nno'),
      use('run', { command: 'x' }, null, { error: { message: 'timed out' } }),
      // Reading is not shown, as with Claude Code. Nor is what is not from the command server.
      use('read_file', { path: 'a' }, 'Exit code: 0\nx'),
      use('run', { command: 'x' }, 'Exit code: 0\nx', { server: 'other' }),
      { type: 'turn.completed' },
    ),
    [
      { event: { kind: 'command', command: 'ls', exitCode: 0, output: 'one\ntwo' } },
      { event: { kind: 'message', text: 'First.' } },
      { event: { kind: 'command', command: 'comment I begin.', exitCode: 0, output: 'posted' } },
      { event: { kind: 'command', command: 'publish fix', exitCode: 1, output: 'no' } },
      { event: { kind: 'command', command: 'x', exitCode: 1, output: 'timed out' } },
    ],
  )
})

test('keeps an event whole, whatever it quotes and however it arrives', async () => {
  const printed = [say('One\u2028two\u2029three é'), use('run', { command: 'cat a' }, 'Exit code: 0\nx\u2028y')].map((entry) => JSON.stringify(entry))
  const bytes = Buffer.from(`${printed[0]}\n\n${printed[1]}`)
  for (const size of [1, 7, bytes.length]) {
    const chunks = Array.from({ length: Math.ceil(bytes.length / size) }, (_, i) => bytes.subarray(i * size, (i + 1) * size))
    const lines: string[] = []
    const stream = Readable.from(chunks, { objectMode: false })
    eachLine(stream, (line) => lines.push(line))
    await once(stream, 'close')
    assert.deepEqual(lines, [printed[0], '', printed[1]])
    assert.deepEqual(read(...lines), [
      { event: { kind: 'message', text: 'One\u2028two\u2029three é' } },
      { event: { kind: 'command', command: 'cat a', exitCode: 0, output: 'x\u2028y' } },
    ])
  }
})

test('hides what looks like a key, and splits a long message', () => {
  const key = `sk-proj-${'a'.repeat(40)}`
  const refresh = `rt_${'b'.repeat(40)}`
  const outputs = read(say(`See ${key}.`), use('run', { command: `echo ${refresh}` }, `Exit code: 0\n${key}`), say('x'.repeat(maxEventText + 1)))
  assert.ok(!/aaaa|bbbb/.test(JSON.stringify(outputs)))
  assert.equal(outputs.length, 4)
})

test('is not upset by lines that are cut off or have another shape', () => {
  assert.deepEqual(read('', '{"type":"item', 'null', '3', '[]', {}, { type: 'item.completed' }, done({}), done({ type: 'mcp_tool_call', server: 'sprout_tools' }), done({ type: 'agent_message' })), [])
})

test('says how it ended, in words of its own', () => {
  const end = (message: string) => {
    const outputs = read({ type: 'error', message }, { type: 'turn.failed', error: { message } })
    assert.ok(!JSON.stringify(outputs).includes('private code'))
    assert.equal(outputs.length, 1)
    return 'end' in outputs[0] ? outputs[0].end : null
  }
  const usage = (resetsAt: string | null) => ({ outcome: 'failed', reason: 'usage_limit', message: 'The usage limit at OpenAI was reached.', resetsAt })
  const failed = (message: string) => ({ outcome: 'failed', reason: 'error', message })
  assert.deepEqual(end('You’ve hit your usage limit. private code, or try again at Dec 28th, 2027 1:20 PM.'), usage('2027-12-28T13:20:00.000Z'))
  assert.deepEqual(end('You’ve hit your usage limit. Try again at 1:20 PM.'), usage(null))
  assert.deepEqual(end('Quota exceeded. Check your plan and billing details.'), usage(null))
  assert.deepEqual(end('unexpected status 401 Unauthorized: private code'), { outcome: 'failed', reason: 'signed_out', message: 'OpenAI no longer accepts this sign-in to Codex.' })
  assert.deepEqual(end('unexpected status 503 Service Unavailable: private code'), failed("OpenAI's API answered with an error (503)."))
  assert.deepEqual(end('{"error":{"message":"The model \'private code\' does not exist or you do not have access to it."}}'), failed('OpenAI does not offer this model to this account.'))
  assert.deepEqual(end('private code'), failed('Codex ended with an error.'))
  // What work.ts adds counts more, because it comes last.
  assert.deepEqual(read({ type: 'sprout.end', reason: 'turns' }), [{ end: { outcome: 'timed_out', limit: 'turns' } }])
  assert.deepEqual(read({ type: 'sprout.end', reason: 'signed_out' }), [{ end: { outcome: 'failed', reason: 'signed_out', message: 'OpenAI no longer accepts this sign-in to Codex.' } }])
})

test('counts each time the model used a tool, and not what one script calls', () => {
  const direct = turnCounter()
  assert.deepEqual([say('x'), use('run', {}, ''), use('run', {}, '')].map((entry) => direct(JSON.stringify(entry))), [0, 1, 2])
  const scripts = turnCounter()
  const script = done({ type: 'tool_call', tool: 'exec' })
  assert.equal([use('run', {}, ''), use('run', {}, ''), script, use('run', {}, ''), script].map((entry) => scripts(JSON.stringify(entry))).at(-1), 2)
  assert.equal(scripts('not JSON'), 2)
})

test('shows a sign-in without what only a terminal understands', () => {
  assert.equal(withoutColors('Open \x1b[94mhttps://auth.openai.com/codex/device\x1b[0m\n\x1b[1;32mABCD-12345\x1b[0m'), 'Open https://auth.openai.com/codex/device\nABCD-12345')
})
