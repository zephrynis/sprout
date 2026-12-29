/** When an issue leads to the next one of a list. */
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { endTrail, followTrail, startTrail } from '../src/components/issues/issue-trail.ts'

test('only an issue that was opened from the list has a place in it', () => {
  startTrail({ ids: ['a', 'b', 'c'], index: 3, last: 'a' })
  assert.equal(followTrail('a', 4)?.next, 'b')
  assert.equal(followTrail('b', 4)?.position, 2)
  // From the inbox, for example, which was opened from there.
  assert.equal(followTrail('c', 6), null)
  assert.equal(followTrail('other', 4), null)
  // The list is where it was left, whatever was opened elsewhere.
  assert.deepEqual(endTrail(3), ['b', 'c', 'a'])
  assert.equal(followTrail('a', 4), null)
})
