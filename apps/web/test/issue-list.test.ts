/** The order of an issue list, and how its search, filters and sorting are kept in the address. */
import assert from 'node:assert/strict'
import { fileURLToPath } from 'node:url'
import { after, describe, test } from 'node:test'
import { defaultParseSearch, defaultStringifySearch } from '@tanstack/react-router'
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
const { sortIssues } = await vite.ssrLoadModule('/src/components/issues/issue-meta.tsx')
const { changeIssueSearch, filtersFrom, filtersToSearch, readIssueSearch, sortFrom, sortToSearch } = await vite.ssrLoadModule('/src/components/issues/issue-search.ts')
const { NONE } = await vite.ssrLoadModule('/src/components/ui/option-menu.tsx')

const issue = (key: string, priority: string, deadline: string | null, created: number, updated: number) => ({
  key,
  priority,
  deadline,
  createdAt: `2026-01-0${created}T00:00:00.000Z`,
  updatedAt: `2026-02-0${updated}T00:00:00.000Z`,
})
const issues = [
  issue('A-1', 'low', '2026-03-02', 1, 4),
  issue('A-2', 'urgent', null, 2, 1),
  issue('A-3', 'none', '2026-03-01', 3, 3),
  issue('A-10', 'low', null, 4, 2),
]
const order = (sort: string, list = issues) => sortIssues(list, sort).map((one: { key: string }) => one.key)

describe('sorting', () => {
  test('by priority: most urgent first, then the newest number', () => {
    assert.deepEqual(order('priority'), ['A-2', 'A-10', 'A-1', 'A-3'])
  })
  test('by deadline: soonest first, and those without one last, by priority', () => {
    assert.deepEqual(order('deadline'), ['A-3', 'A-1', 'A-2', 'A-10'])
    assert.deepEqual(order('deadline', [...issues].reverse()), ['A-3', 'A-1', 'A-2', 'A-10'])
  })
  test('by updated and created: most recent first', () => {
    assert.deepEqual(order('updated'), ['A-1', 'A-3', 'A-10', 'A-2'])
    assert.deepEqual(order('created'), ['A-10', 'A-3', 'A-2', 'A-1'])
  })
  test('equal times go by priority, and the list passed in is left alone', () => {
    const same = [issue('A-1', 'low', null, 1, 1), issue('A-2', 'high', null, 1, 1)]
    assert.deepEqual(order('updated', same), ['A-2', 'A-1'])
    assert.equal(same[0].key, 'A-1')
  })
})

describe('the address', () => {
  /** Writes a search to an address and reads it back, as the router does. */
  const reload = (search: object) => readIssueSearch(defaultParseSearch(defaultStringifySearch(search)))

  test('brings back search, filters and sorting', () => {
    const filters = { statuses: ['todo', 'in_progress'], assignees: [NONE, 'user-1'], labels: ['label-1', 'label-2'] }
    const search = reload({ q: 'log in & out', ...filtersToSearch(filters), ...sortToSearch('deadline') })
    assert.equal(search.q, 'log in & out')
    assert.equal(search.assignee, 'none,user-1')
    assert.deepEqual(filtersFrom(search), filters)
    assert.equal(sortFrom(search), 'deadline')
  })
  test('brings back text that looks like something else', () => {
    for (const q of ['42', 'true', '007', '{"a":1}', '"quoted"', '100%', 'a,b']) assert.equal(reload({ q }).q, q)
  })
  test('reads one typed by hand', () => {
    assert.deepEqual(readIssueSearch(defaultParseSearch('?q=42&status=todo,done')), { q: '42', status: 'todo,done' })
  })
  test('drops what is unknown, repeated, empty or the default', () => {
    assert.deepEqual(readIssueSearch({ q: '  ', status: 'nope,todo,,todo', assignee: ',', label: ['x'], sort: 'random', other: 1 }), { status: 'todo' })
    assert.deepEqual(readIssueSearch({ sort: 'priority' }), {})
    assert.equal(sortFrom({}), 'priority')
  })
  test('a cleared filter replaces the one that was there, and leaves the others', () => {
    const before = { status: 'todo', label: 'label-1' }
    const change = filtersToSearch({ statuses: [] })
    assert.ok('status' in change && !('label' in change))
    assert.deepEqual(reload(changeIssueSearch(before, change)), { label: 'label-1' })
    assert.deepEqual(reload(changeIssueSearch({ sort: 'created' }, sortToSearch('priority'))), {})
  })
  test('keeps the board, and leaves out the list, which is the default', () => {
    assert.deepEqual(reload(changeIssueSearch({ status: 'todo' }, { view: 'board' })), { status: 'todo', view: 'board' })
    assert.deepEqual(reload(changeIssueSearch({ q: 'a', view: 'board' }, { view: undefined })), { q: 'a' })
    assert.deepEqual(readIssueSearch({ view: 'list' }), {})
    // Clearing the filters stays on the board.
    assert.deepEqual(reload(changeIssueSearch({ status: 'todo', view: 'board' }, filtersToSearch({ statuses: [] }))), { view: 'board' })
  })
  test('is the same whatever order things were chosen in', () => {
    const one = changeIssueSearch(changeIssueSearch({}, { sort: 'deadline' }), { q: 'a' })
    const other = changeIssueSearch(changeIssueSearch({}, { q: 'a' }), { sort: 'deadline' })
    assert.equal(defaultStringifySearch(one), '?q=a&sort=deadline')
    assert.equal(defaultStringifySearch(other), '?q=a&sort=deadline')
  })
})
