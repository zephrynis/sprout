/** What the account page says after a code was sent to Claude Code. */
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { CODE_STATUS, codeState } from '../src/components/agents/sign-in-code.ts'

const before = 'Open https://claude.example/sign-in and paste the code here:'

test('is being checked until the program says something, and what it then says is no error', () => {
  assert.equal(codeState(false, null, before), 'none')
  assert.equal(codeState(true, null, before), 'checking')
  assert.equal(codeState(false, before, before), 'checking')
  // Shown for as long as it takes to ask who is signed in, which starts a container.
  assert.equal(codeState(false, before, `${before}\nLogin successful.`), 'answered')
  assert.equal(codeState(true, before, `${before}\nThat code is not valid.`), 'checking')
  assert.match(CODE_STATUS.answered, /Checking whether you are signed in/)
})
