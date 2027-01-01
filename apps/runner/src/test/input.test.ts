import assert from 'node:assert/strict'
import { createInterface } from 'node:readline'
import { Readable } from 'node:stream'
import { test } from 'node:test'
import { fetchInputSchema, parse, toLine, workInputSchema } from '../input.ts'

test('accepts the addresses that code hosts use, and hands them on unchanged', () => {
  for (const url of [
    'https://github.com/acme/app.git',
    'https://GitLab.example.com/group/sub-group/my_app',
    'https://code.example:8443/git/~ada/c++.git/',
    'https://192.0.2.1/acme/app.git',
    'https://[2001:db8::1]:8443/acme/app.git',
  ]) {
    const input = { repository: 'acme/app', url, branches: [{ name: 'main', commit: 'a'.repeat(40) }], token: 'x' }
    assert.equal(parse(fetchInputSchema, input).url, url)
  }
})

test('an agent that can only read cannot publish', () => {
  const input = { account: '5b1e7c1c-7f0f-4a0e-9d51-0d2f0c5b7a11', prompt: 'Look at it' }
  assert.equal(parse(workInputSchema, { ...input, readOnly: true }).readOnly, true)
  assert.throws(() => parse(workInputSchema, { ...input, readOnly: true, publish: { prefix: 'sprout/x-1', committerEmail: 'a@b.test' } }), /can only read/)
  assert.throws(() => parse(workInputSchema, { ...input, readOnly: false }))
})

test('hands a value over on one line, whatever is in it', async () => {
  const value = { prompt: 'one\ntwo\r\nthree\u2028four\u2029five \\u2028' }
  const lines: string[] = []
  for await (const line of createInterface({ input: Readable.from([toLine(value)]) })) lines.push(line)
  assert.equal(lines.length, 1)
  assert.deepEqual(JSON.parse(lines[0]), value)
})
