/** What a row of the inbox says, and which comment it is about. */
import assert from 'node:assert/strict'
import { after, test } from 'node:test'
import { openModules } from './sync-helpers.ts'

const modules = await openModules()
after(() => modules.close())
const { findComment, toItem } = await modules.load('../components/inbox/notifications.ts')

const common = { id: 'n', read: false, time: '5m' }
const issue = { key: 'ENG-1', title: 'Fix it', status: 'todo' }
const comment = (excerpt: string | null, more = {}) => ({ ...common, type: 'comment', actor: 'Ben', agentRunId: null, isReply: false, target: null, excerpt, issue, ...more })

test('a comment shows how it starts, without its Markdown', () => {
  const { excerpt, ...item } = toItem(comment('See [the **docs**](https://example.com)\n\n- one'))
  assert.equal(excerpt, 'See the docs one')
  assert.deepEqual(item, { id: 'n', type: 'comment', actor: 'Ben', verb: 'commented', ref: 'ENG-1', title: 'Fix it', status: 'todo', time: '5m', unread: true })
  assert.equal(toItem(comment(null, { isReply: true })).verb, 'replied')
  assert.equal(toItem(comment('Never shown', { type: 'status', target: 'Done' })).excerpt, undefined)
  const mention = toItem(comment('Ask **@ada**', { type: 'mention' }))
  assert.deepEqual([mention.verb, mention.excerpt], ['mentioned you', 'Ask @ada'])
})

test('pull requests and runs lead to their own pages', () => {
  const pullRequest = { id: 'p', number: 7, title: 'Add it', state: 'open', repository: 'acme/web' }
  assert.deepEqual(toItem({ ...common, type: 'pull_request', event: 'approved', actor: 'ben-l', pullRequest }), {
    id: 'n', type: 'pull_request', time: '5m', unread: true, actor: 'ben-l', verb: 'approved it', ref: '#7', title: 'Add it', pull: { id: 'p', state: 'open' },
  })
  const run = { id: 'r', kind: 'work', issueKey: 'ENG-1', verdict: null, endReason: null, hasUnclearPush: false, pullRequest: { id: 'p', number: 7 } }
  const item = toItem({ ...common, type: 'agent', event: 'finished', run, issue: null })
  assert.deepEqual([item.runId, item.ref, item.title, item.excerpt], ['r', 'ENG-1', 'Deleted issue', 'Opened draft pull request #7.'])
})

test('a release of Sprout leads to its page on GitHub', () => {
  const url = 'https://github.com/zephrynis/sprout/releases/tag/v0.2.0'
  assert.deepEqual(toItem({ ...common, type: 'release', release: { version: '0.2.0', url } }), {
    id: 'n', type: 'release', time: '5m', unread: true, actor: 'Sprout', verb: 'has a new release', ref: '0.2.0', title: 'Ready to install', releaseUrl: url,
  })
})

test('the comment a notification is about is found, unless it has no text', () => {
  const activity = [
    { id: '1', type: 'commented', body: 'First', replies: [] },
    { id: '2', type: 'commented', body: 'Second', replies: [{ id: '2a', body: 'Yes' }, { id: '2b' }] },
    { id: '3', type: 'mentioned', target: '@ben', replies: [] },
  ]
  const find = (eventId: string) => findComment({ activity }, { eventId })
  assert.deepEqual(find('1'), { body: 'First' })
  assert.deepEqual([find('2a').body, find('2a').parent.id], ['Yes', '2'])
  assert.deepEqual([find('2b'), find('3'), find('4'), findComment(undefined, { eventId: '1' })], [undefined, undefined, undefined, undefined])
})
