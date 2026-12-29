/** What the account page says after a code was sent to Claude Code. */
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { codeState, codeStatus, waitsFor } from '../src/components/agents/sign-in-code.ts'

const before = 'Open https://claude.example/sign-in and paste the code here:'

test('is being checked until the program says something, and what it then says is no error', () => {
  assert.equal(codeState(false, null, before), 'none')
  assert.equal(codeState(true, null, before), 'checking')
  assert.equal(codeState(false, before, before), 'checking')
  // Shown for as long as it takes to ask who is signed in, which starts a container.
  assert.equal(codeState(false, before, `${before}\nLogin successful.`), 'answered')
  assert.equal(codeState(true, before, `${before}\nThat code is not valid.`), 'checking')
  assert.match(codeStatus('answered', 'Claude Code'), /^Claude Code has answered. Checking whether you are signed in/)
})

test('what someone has to do follows from what the program printed', () => {
  assert.deepEqual(waitsFor('claude', before), { kind: 'code', address: 'https://claude.example/sign-in' })
  assert.equal(waitsFor('claude', '').kind, 'nothing')
  assert.equal(waitsFor('codex', '').kind, 'nothing')
  assert.deepEqual(waitsFor('codex', 'Waiting for a key of the OpenAI API.\n'), { kind: 'key' })
  const device = `Follow these steps to sign in with ChatGPT using device code authorization:

1. Open this link in your browser and sign in to your account
   https://auth.openai.example/codex/device

2. Enter this one-time code (expires in 15 minutes)
   ABCD-1E2F3
`
  assert.deepEqual(waitsFor('codex', device), { kind: 'approval', address: 'https://auth.openai.example/codex/device', code: 'ABCD-1E2F3' })
})
