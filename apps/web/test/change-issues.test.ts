/** What undo leaves alone, as it was changed again since. */
import assert from 'node:assert/strict'
import { after, test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { createServer } from 'vite'

const root = fileURLToPath(new URL('..', import.meta.url))
const vite = await createServer({
  root,
  configFile: false,
  logLevel: 'error',
  server: { middlewareMode: true, hmr: false, ws: false },
  appType: 'custom',
  optimizeDeps: { noDiscovery: true },
  resolve: { alias: { '@': `${root}src` } },
})
after(() => vite.close())
Object.assign(globalThis, { window: { location: { hostname: 'localhost' }, addEventListener() {} }, document: { addEventListener() {} } })
const { isAsLeft } = await vite.ssrLoadModule('/src/components/issues/change-issues.ts')

const bug = { id: 'bug', name: 'Bug' }
const slow = { id: 'slow', name: 'Slow' }
const left = { title: 'One', priority: 'high', assignee: { id: 'ann', name: 'Ann' }, project: null, labels: [bug, slow] }

test('a field that someone changed again is not as it was left', () => {
  assert.equal(isAsLeft({ issue: left, patch: { priority: 'low' } }, { ...left, priority: 'urgent' }), false)
  assert.equal(isAsLeft({ issue: left, patch: { assignee: null } }, { ...left, assignee: null }), false)
  assert.equal(isAsLeft({ issue: left, patch: { labels: [] } }, { ...left, labels: [bug] }), false)
})

test('changes to other fields do not matter', () => {
  assert.equal(isAsLeft({ issue: left, patch: { priority: 'low' } }, { ...left, title: 'Two', assignee: null }), true)
})

test('people and labels are the same by id, in any order and by any name', () => {
  assert.equal(isAsLeft({ issue: left, patch: { assignee: null } }, { ...left, assignee: { id: 'ann', name: 'Anna' } }), true)
  assert.equal(isAsLeft({ issue: left, patch: { labels: [] } }, { ...left, labels: [slow, { ...bug, name: 'Defect' }] }), true)
  assert.equal(isAsLeft({ issue: left, patch: { project: { id: 'web', name: 'Web' } } }, { ...left, project: null }), true)
})
