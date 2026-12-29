import assert from 'node:assert/strict'
import { test } from 'node:test'
import { carriesOver, keyToSend } from '../src/components/settings/stored-key.ts'

const anthropic = { provider: 'anthropic', baseUrl: null, hasKey: true }
const own = { provider: 'openai', baseUrl: 'https://models.example.com/v1', hasKey: true }
const local = { provider: 'openai', baseUrl: 'http://localhost:11434/v1' }

test('a stored key stays with its server', () => {
  assert.equal(carriesOver(anthropic, { provider: 'anthropic', baseUrl: null }), true)
  assert.equal(carriesOver(own, { ...own, baseUrl: ' https://MODELS.example.com/v2 ' }), true)
  for (const next of [local, { ...own, baseUrl: '' }, { provider: 'anthropic', baseUrl: null }]) assert.equal(carriesOver(own, next), false)
  assert.equal(carriesOver({ ...own, hasKey: false }, own), false)
  assert.equal(carriesOver(null, own), false)
})

test('an empty field keeps the key, unless it is for another server or was given up', () => {
  assert.equal(keyToSend(own, own, '', false), undefined)
  assert.equal(keyToSend(own, own, ' ', true), null)
  assert.equal(keyToSend(own, local, '', false), null)
  assert.equal(keyToSend(anthropic, local, '', false), null)
  assert.equal(keyToSend(own, own, ' new ', true), 'new')
  // Nothing is known to be stored, so nothing is given up.
  assert.equal(keyToSend(null, local, '', false), undefined)
  assert.equal(keyToSend({ ...local, hasKey: false }, local, '', false), undefined)
  // Anthropic always needs one.
  assert.equal(keyToSend(anthropic, { provider: 'anthropic', baseUrl: null }, '', true), undefined)
})
