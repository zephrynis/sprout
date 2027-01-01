import assert from 'node:assert/strict'
import { test } from 'node:test'
import { modelFor } from '../src/components/agents/typed-model.ts'

const claude = { agent: 'claude', model: 'sonnet' }
const codex = { agent: 'codex', model: null }

test('what was typed is used, also if it is nothing', () => {
  assert.equal(modelFor('claude', null, claude), 'sonnet')
  assert.equal(modelFor('claude', { agent: 'claude', name: 'opus' }, claude), 'opus')
  assert.equal(modelFor('claude', { agent: 'claude', name: '' }, claude), '')
})

test('a model typed for one program is not sent to another that is suggested since', () => {
  const typed = { agent: 'claude', name: 'opus' }
  assert.equal(modelFor('codex', typed, codex), '')
  assert.equal(modelFor('codex', typed, { ...codex, model: 'gpt-5' }), 'gpt-5')
})

test('while another program is read about, the suggestion for the one before is not its own', () => {
  assert.equal(modelFor('codex', null, claude), '')
  assert.equal(modelFor('codex', { agent: 'codex', name: 'gpt-5' }, claude), 'gpt-5')
})
