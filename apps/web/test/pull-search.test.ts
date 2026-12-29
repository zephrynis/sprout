/** Finding pull requests in the copy of the workspace, and when one is asked for again. */
import assert from 'node:assert/strict'
import { after, test } from 'node:test'
import { openModules } from './sync-helpers.ts'

const modules = await openModules()
after(() => modules.close())
const { asCopied, findByAddress, isAddress, narrow } = await modules.load('../components/pull-requests/pull-search.ts')
const { pullRequestQuery } = await modules.load('api/pull-requests.ts')

const pull = (id: string, more = {}) => ({
  id, number: Number(id), title: `Pull ${id}`, url: `https://github.com/acme/web/pull/${id}`, author: { id: '7', name: 'ada-l' }, repository: { id: 'web', name: 'acme/web' }, labels: [], issues: [], ...more,
})
const pulls = [pull('1', { labels: ['bug'], issues: ['ENG-5'] }), pull('12', { repository: { id: 'api', name: 'acme/api' }, author: null, labels: ['docs'] }), pull('3', { url: null })]

test('a pasted address finds its pull request, from any of its pages', () => {
  const at = (address: string) => findByAddress(pulls, address)?.id
  assert.equal(at('https://github.com/acme/web/pull/1'), '1')
  assert.equal(at('https://github.com/acme/web/pull/1/'), '1')
  assert.equal(at('https://github.com/acme/web/pull/1/files?w=1#diff-0'), '1')
  // Not the first one, whose address this one starts with.
  assert.equal(at('https://github.com/acme/web/pull/12'), '12')
  assert.equal(at('https://github.com/acme/web/pull/120'), undefined)
  assert.equal(at('https://gitlab.com/acme/web/pull/1'), undefined)
  assert.equal(at('https://['), undefined)
  assert.deepEqual([isAddress(' https://github.com/acme '), isAddress('see https://github.com'), isAddress('ENG-5')], [true, false, false])
})

test('search looks at everything a row says, and filters go with it', () => {
  const found = (more = {}) => narrow(pulls, { search: '', repositoryIds: [], labels: [], ...more }).map(({ id }: { id: string }) => id)
  assert.deepEqual(found(), ['1', '12', '3'])
  assert.deepEqual(['#12', 'ACME/api', 'ada-l', ' eng-5 ', 'nothing'].map((search) => found({ search })), [['12'], ['12'], ['1', '3'], ['1'], []])
  assert.deepEqual(found({ labels: ['bug', 'docs'] }), ['1', '12'])
  assert.deepEqual(found({ labels: ['bug', 'docs'], repositoryIds: ['api'] }), ['12'])
  assert.deepEqual(found({ labels: ['bug'], search: '#12' }), [])
})

test('linked issues are shown as they are now, and those the copy lacks as they were read', () => {
  const linked = [{ id: '1', key: 'ENG-1', title: 'Before', status: 'todo' }, { id: '2', key: 'ENG-2', title: 'Unknown', status: 'todo' }]
  const now = { id: '1', key: 'ENG-1', title: 'After', status: 'done' }
  assert.deepEqual(asCopied(linked, [now]), [now, linked[1]])
  assert.equal(asCopied(linked, undefined), linked)
})

test('a pull request is only asked for again by itself while it is merged, or if nothing else would', () => {
  const next = (state: object, isLive: boolean) => pullRequestQuery('1', isLive).refetchInterval({ state: { status: 'success', data: { isMerging: false }, ...state } })
  assert.equal(next({}, true), false)
  assert.equal(next({}, false), 30_000)
  assert.equal(next({ status: 'error' }, true), 30_000)
  for (const isLive of [true, false]) assert.equal(next({ data: { isMerging: true } }, isLive), 3000)
})
