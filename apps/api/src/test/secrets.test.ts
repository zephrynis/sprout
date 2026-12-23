import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { afterEach, describe, test } from 'node:test'
import { SecretError, decryptSecret, encryptSecret, secretKeys, usesCurrentKey } from '../secrets.ts'

const newKey = () => randomBytes(32).toString('base64')
const place = { table: 'connections', column: 'secrets', id: 'row-1' }

function useKeys(current?: string, previous?: string) {
  delete process.env.SPROUT_SECRET_KEY
  delete process.env.SPROUT_SECRET_KEY_PREVIOUS
  if (current !== undefined) process.env.SPROUT_SECRET_KEY = current
  if (previous !== undefined) process.env.SPROUT_SECRET_KEY_PREVIOUS = previous
}
afterEach(() => useKeys())

describe('encrypting secrets', () => {
  test('a value comes back as it went in, and never looks the same twice', () => {
    useKeys(newKey())
    for (const value of ['shh', '', 'pässwörd 🌱', 'x'.repeat(5000)]) {
      const stored = encryptSecret(value, place)
      assert.match(stored, /^v1\.[0-9a-f]{8}\.[\w-]+\.[\w-]+$/)
      assert.equal(decryptSecret(stored, place), value)
      assert.notEqual(encryptSecret(value, place), stored)
    }
  })

  test('another key cannot decrypt it, even one claiming the same ID', () => {
    useKeys(newKey())
    const stored = encryptSecret('shh', place)
    useKeys(newKey())
    assert.throws(() => decryptSecret(stored, place), SecretError)

    const parts = stored.split('.')
    parts[1] = encryptSecret('other', place).split('.')[1]
    assert.throws(() => decryptSecret(parts.join('.'), place), SecretError)
  })

  test('an altered value is refused', () => {
    useKeys(newKey())
    const parts = encryptSecret('shh', place).split('.')
    // The nonce, the ciphertext and, at the end, the tag.
    for (const [part, byte] of [[2, 0], [3, 0], [3, -1]]) {
      const bytes = Buffer.from(parts[part], 'base64url')
      bytes[byte < 0 ? bytes.length + byte : byte] ^= 1
      const altered = parts.with(part, bytes.toString('base64url')).join('.')
      assert.throws(() => decryptSecret(altered, place), SecretError)
    }
    for (const malformed of ['', 'shh', 'v1.a.b.c', `v2.${parts.slice(1).join('.')}`, `${parts.join('.')}.more`]) {
      assert.throws(() => decryptSecret(malformed, place), SecretError)
    }
  })

  test('a value copied to another row, column or table is refused', () => {
    useKeys(newKey())
    const stored = encryptSecret('shh', place)
    for (const elsewhere of [{ id: 'row-2' }, { column: 'name' }, { table: 'integrations' }]) {
      assert.throws(() => decryptSecret(stored, { ...place, ...elsewhere }), SecretError)
    }
  })

  test('after changing the key, old values need the previous one and new values do not', () => {
    const [first, second] = [newKey(), newKey()]
    useKeys(first)
    const old = encryptSecret('shh', place)
    assert.equal(usesCurrentKey(old), true)

    useKeys(second, first)
    assert.equal(decryptSecret(old, place), 'shh')
    assert.equal(usesCurrentKey(old), false)
    const renewed = encryptSecret('shh', place)
    assert.equal(usesCurrentKey(renewed), true)

    useKeys(second)
    assert.equal(decryptSecret(renewed, place), 'shh')
    assert.throws(() => decryptSecret(old, place), SecretError)
  })

  test('no key is allowed, but a malformed one is refused without repeating it', () => {
    assert.equal(secretKeys(), null)
    useKeys('', '')
    assert.equal(secretKeys(), null)
    assert.throws(() => encryptSecret('shh', place), SecretError)

    for (const bad of ['too-short', randomBytes(16).toString('base64'), randomBytes(32).toString('hex')]) {
      useKeys(bad)
      assert.throws(
        () => secretKeys(),
        (error: Error) => error.message.startsWith('SPROUT_SECRET_KEY must be') && !error.message.includes(bad),
      )
    }
    useKeys(undefined, newKey())
    assert.throws(() => secretKeys(), /without SPROUT_SECRET_KEY/)
  })
})
