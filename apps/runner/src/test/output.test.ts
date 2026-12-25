/** Lines as Claude Code 2.1.357 printed them, cut to the fields that matter. stages.test.ts runs the program itself. */
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { claudeReader } from '../claude/output.ts'
import { maxEventText } from '../runner.ts'

const read = (...entries: unknown[]) => {
  const reader = claudeReader()
  return entries.flatMap((entry) => reader(typeof entry === 'string' ? entry : JSON.stringify(entry)))
}
const use = (id: string, name: string, input: object) => ({ type: 'assistant', message: { content: [{ type: 'tool_use', id, name, input }] } })
const result = (id: string, content: unknown) => ({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: id, content }] } })
const run = 'mcp__sprout_tools__run'

test('reads what was said and which commands ran, but not what it says it edited', () => {
  assert.deepEqual(
    read(
      { type: 'system', subtype: 'init', tools: [] },
      { type: 'assistant', message: { content: [{ type: 'text', text: 'First.' }, { type: 'text', text: ' ' }] } },
      use('a', run, { command: 'npm test' }),
      use('b', run, { command: 'ls' }),
      use('c', 'Write', { file_path: '/work/x', content: 'y' }),
      { type: 'tool_progress', tool_use_id: 'a' },
      result('c', 'File created'),
      result('b', [{ type: 'text', text: 'Exit code: 0\none\ntwo' }]),
      result('a', 'Exit code: 1\nfailed'),
      use('d', run, { command: 'false' }),
      result('d', 'Exit code: 1'),
      { type: 'user', message: { content: [{ type: 'text', text: '[Request interrupted by user]' }] } },
    ),
    [
      { event: { kind: 'message', text: 'First.' } },
      { event: { kind: 'command', command: 'ls', exitCode: 0, output: 'one\ntwo' } },
      { event: { kind: 'command', command: 'npm test', exitCode: 1, output: 'failed' } },
      { event: { kind: 'command', command: 'false', exitCode: 1, output: '' } },
    ],
  )
})

test('takes an answer that is not worded as the command server would for a failure', () => {
  for (const content of ['MCP tool call timed out', 'Exit code: ', 'Exit code: -1\nx', 'Exit code: 99999\nx', [], [{}]]) {
    const [output] = read(use('a', run, { command: 'x' }), result('a', content))
    assert.ok('event' in output && output.event.kind === 'command' && output.event.exitCode === 1, JSON.stringify(content))
  }
})

test('shows what it did with the issue as commands', () => {
  const tool = (name: string) => `mcp__sprout_tools__${name}`
  const outputs = read(
    use('a', tool('comment'), { body: 'I begin.', reply_to: 'x' }),
    use('b', tool('read_comments'), {}),
    use('c', tool('set_status'), { status: 'todo' }),
    ...['a', 'b', 'c'].map((id) => result(id, 'Exit code: 0\nfine')),
  )
  assert.deepEqual(outputs.map((output) => 'event' in output && output.event.kind === 'command' && [output.event.command, output.event.output]), [
    ['comment I begin.', 'fine'],
    ['read_comments', 'fine'],
    ['set_status todo', 'fine'],
  ])
})

test('is not upset by lines that are cut off or have another shape', () => {
  assert.deepEqual(read('', '{"type":"assis', 'null', '3', '[]', {}, { type: 'assistant' }, { type: 'user', message: { content: 'text' } }, { type: 'assistant', message: { content: [{}] } }), [])
})

test('says how it ended, in words of its own', () => {
  const secret = 'private code'
  const end = (...entries: object[]) => {
    const outputs = read(...entries)
    assert.ok(!JSON.stringify(outputs).includes(secret))
    return outputs
  }
  const failed = { type: 'result', subtype: 'success', is_error: true, result: secret }
  assert.deepEqual(end({ type: 'result', subtype: 'success', is_error: false, result: secret, terminal_reason: 'completed' }), [])
  assert.deepEqual(end({ ...failed, terminal_reason: 'max_turns' }), [{ end: { outcome: 'timed_out', limit: 'turns' } }])

  const limit = { type: 'rate_limit_event', rate_limit_info: { status: 'rejected', resetsAt: 1798110000 } }
  const message = "Claude's usage limit was reached."
  assert.deepEqual(end(limit, { ...failed, api_error: 'usage_limit_reached', api_error_status: 429 }), [
    { end: { outcome: 'failed', reason: 'usage_limit', message, resetsAt: '2026-12-24T11:00:00.000Z' } },
  ])
  assert.deepEqual(end({ ...failed, api_error: 'usage_limit_reached' }), [{ end: { outcome: 'failed', reason: 'usage_limit', message, resetsAt: null } }])

  for (const entries of [[{ ...failed, api_error_status: 401 }], [{ type: 'assistant', error: 'authentication_failed' }, failed]]) {
    const [output] = end(...entries)
    assert.ok('end' in output && output.end.outcome === 'failed' && output.end.reason === 'signed_out')
  }
  const [other] = end({ ...failed, api_error_status: 529 })
  assert.ok('end' in other && other.end.outcome === 'failed' && other.end.reason === 'error' && other.end.message.includes('529'))
})

test('nothing of a long message is lost', () => {
  const text = `${'A line.\n'.repeat(700)}${'x'.repeat(5000)}${'😀'.repeat(3000)}`
  const texts = read({ type: 'assistant', message: { content: [{ type: 'text', text }] } }).map((output) => ('event' in output && output.event.kind === 'message' ? output.event.text : ''))
  assert.equal(texts.join(''), text)
  assert.ok(texts.every((piece) => piece.length <= maxEventText))
  // It would throw at half a character.
  texts.forEach(encodeURIComponent)
  assert.ok(texts[0].endsWith('A line.\n'))
})

test('hides secrets before a message is cut, so that none is left in two parts', () => {
  const before = 'x'.repeat(maxEventText - 40) + ' '
  const after = ' after ' + 'y'.repeat(100)
  for (const secret of ['-----BEGIN RSA PRIVATE KEY-----\nprivate material here\n-----END RSA PRIVATE KEY-----', 'ghp_' + 'A'.repeat(64)]) {
    const events = read({ type: 'assistant', message: { content: [{ type: 'text', text: before + secret + after }] } })
    const texts = events.map((output) => ('event' in output && output.event.kind === 'message' ? output.event.text : ''))
    assert.equal(texts.length, 2)
    assert.equal(texts.join(''), `${before}[hidden]${after}`)
  }
})

test('hides the whole of a key in what a command says, of which only the end is kept', () => {
  const key = `-----BEGIN PRIVATE KEY-----\n${'k'.repeat(maxEventText)}\n-----END PRIVATE KEY-----`
  assert.deepEqual(read(use('a', 'mcp__sprout_tools__run', { command: 'cat key' }), result('a', `Exit code: 0\n${key}\nDone.`)), [
    { event: { kind: 'command', command: 'cat key', exitCode: 0, output: '[hidden]\nDone.' } },
  ])
})

test('names the repository that was opened or published to', () => {
  const branches = [{ name: 'schema' }, { name: 'api' }]
  assert.deepEqual(
    read(
      use('a', 'mcp__sprout_tools__open', { repository: 'acme/api' }),
      result('a', 'Exit code: 0\nacme/api is at /work/acme/api.'),
      use('b', 'mcp__sprout_tools__publish', { repository: 'acme/api', branches }),
      result('b', 'Exit code: 1\nNo.'),
      use('c', 'mcp__sprout_tools__publish', { branches }),
      result('c', 'Exit code: 0\nPushed.'),
    ),
    [
      { event: { kind: 'command', command: 'open acme/api', exitCode: 0, output: 'acme/api is at /work/acme/api.' } },
      { event: { kind: 'command', command: 'publish schema api in acme/api', exitCode: 1, output: 'No.' } },
      { event: { kind: 'command', command: 'publish schema api', exitCode: 0, output: 'Pushed.' } },
    ],
  )
})
