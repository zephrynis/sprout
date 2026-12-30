/** All of it together, as pages use it: the hooks, with a pretend browser and API. */
import assert from 'node:assert/strict'
import { after, beforeEach, test } from 'node:test'
import { QueryClientProvider } from '@tanstack/react-query'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { everything, issue, member, openModules, pull, repository, team } from './sync-helpers.ts'
import { createStorage } from './sync-storage.ts'

const session = { user: { id: 'ada', name: 'Ada', email: '' }, workspace: { id: 'team', name: 'Team', slug: 'team' }, role: 'owner', isAdmin: false, hasPassword: true }
const storage = createStorage()
const stored = new Map<string, string>()
const network = { isOnline: true }
const asked: { path: string; viewer: string | null; body: any }[] = []
const streams: Stream[] = []
/** What the API answers, by method and path. A function makes the answer at the time. */
const answers = new Map<string, unknown>()

class Stream extends EventTarget {
  onerror: (() => void) | null = null
  isOpen = true
  url: string
  constructor(url: string) {
    super()
    this.url = url
    streams.push(this)
  }
  close() {
    this.isOpen = false
  }
  send(name: string, data?: unknown) {
    this.dispatchEvent(new MessageEvent(name, { data: data === undefined ? '' : JSON.stringify(data) }))
  }
}
const localStorage = { getItem: (key: string) => stored.get(key) ?? null, setItem: (key: string, value: string) => stored.set(key, value), removeItem: (key: string) => stored.delete(key) }
const page = Object.assign(new EventTarget(), { setTimeout, clearTimeout, setInterval, clearInterval, indexedDB: storage.factory, localStorage, sessionStorage: localStorage, location: { hostname: 'sprout.example.com', pathname: '/issues', search: '' } })
const shownPage = Object.assign(new EventTarget(), { visibilityState: 'visible', hidden: false, querySelectorAll: () => [], documentElement: { style: Object.assign([], { setProperty() {}, removeProperty() {} }), dataset: {} } })
Object.assign(globalThis, { window: page, document: shownPage, localStorage, EventSource: Stream })
globalThis.fetch = async (input, init) => {
  const path = `${init?.method ?? 'GET'} ${String(input).replace('/api', '')}`
  asked.push({ path, viewer: new Headers(init?.headers).get('X-Sprout-Viewer'), body: init?.body && JSON.parse(String(init.body)) })
  if (!network.isOnline) throw new TypeError('Failed to fetch')
  const known = [...answers].find(([start]) => path.startsWith(start))?.[1]
  const answer = typeof known === 'function' ? await known() : known
  if (answer instanceof Response) return answer
  return answer === undefined ? Response.json({ error: { code: 'not_found', message: path } }, { status: 404 }) : Response.json(answer)
}

const modules = await openModules()
const { queryClient } = await modules.load('query-client.ts')
const { sync } = await modules.load('sync/browser.ts')
const hooks = await modules.load('sync/index.ts')
const { ConnectionError } = await modules.load('api/client.ts')
const { issueQuery, sessionQuery } = await modules.load('api/queries.ts')
after(() => {
  sync.stop()
  queryClient.clear()
  return modules.close()
})
beforeEach(() => void asked.splice(0))

const settle = () => new Promise((resolve) => setTimeout(resolve, 60))
/** What a component gets from a hook that is drawn now. */
function draw<T = any>(hook: () => T): T {
  let result!: T
  const Component = () => {
    result = hook()
    return null
  }
  renderToStaticMarkup(createElement(QueryClientProvider, { client: queryClient }, createElement(Component)))
  return result
}
const versioned = (data: unknown, version: number) => Response.json(data, { headers: { 'X-Sync-Version': String(version) } })
const wire = (id: string, more = {}) => ({ ...issue(id), description: 'Text', assignee: null, project: null, labels: [], parent: null, subIssueCount: 0, subIssueDoneCount: 0, activity: [], ...more })

test('hooks have nothing until the copy is there, and then need no request', async () => {
  assert.equal(draw(hooks.useIssues), undefined)
  assert.equal(draw(hooks.useSyncStatus).state, 'loading')
  answers.set('GET /auth/session', session)
  answers.set('GET /sync/bootstrap', everything({
    team: [team('eng', { nextIssueNumber: 3 })], member: [member('ada', { role: 'owner' })], issue: [issue('1', { assigneeId: 'ada' }), issue('2', { parentId: '1' })],
    repository: [repository('web')], pull: [pull('a', { issueIds: ['1'], author: { id: '7', name: 'ada-l' } })],
  }))
  await queryClient.fetchQuery(sessionQuery)
  sync.start()
  await settle()
  assert.deepEqual(asked.map(({ path, viewer }) => [path, viewer]), [['GET /auth/session', null], ['GET /sync/bootstrap', 'ada.team']])
  assert.equal(streams.at(-1)!.url, '/api/sync/stream?since=10&epoch=first&schema=4&viewer=ada.team')
  asked.splice(0)

  assert.deepEqual(draw(hooks.useIssues).map(({ key }: any) => key), ['ENG-1', 'ENG-2'])
  assert.equal(draw(() => hooks.useIssue('ENG-1')).linkedPullRequests[0].id, 'a')
  assert.equal(draw(() => hooks.useIssue('ENG-7')), null)
  const { retry, ...status } = draw(hooks.useSyncStatus)
  assert.deepEqual([status, typeof retry], [{ state: 'ready', error: null, isLive: true }, 'function'])
  for (const hook of [hooks.useIssues, hooks.useTeams, hooks.useMembers, hooks.useLabels, hooks.useProjects, hooks.useRepositories, hooks.useNotifications]) assert.equal(draw(hook), draw(hook))
  assert.deepEqual(asked, [])
})

test('pull requests of someone go by their own accounts, which are asked for', async () => {
  answers.set('GET /pull-requests/account', { hasAccount: true, accounts: [{ integrationId: 'github', accountId: '7' }] })
  const created = () => draw(() => hooks.usePullRequests({ view: 'created', states: ['open'] }))
  assert.deepEqual([created().pullRequests, created().hasAccount], [undefined, undefined])
  await queryClient.fetchQuery((await modules.load('api/pull-requests.ts')).hostAccountQuery)
  assert.deepEqual([created().pullRequests.map(({ id }: any) => id), created().hasAccount], [['a'], true])
  assert.deepEqual(draw(() => hooks.usePullRequests({ view: 'review', states: ['open'] })).pullRequests, [])
})

test('a change goes out with whom the page shows, and the copy is asked for if it does not come by itself', async () => {
  answers.set('GET /issues/ENG-1', wire('1'))
  await queryClient.fetchQuery(issueQuery('ENG-1'))
  asked.splice(0)
  answers.set('PATCH /issues/1', () => versioned(wire('1', { status: 'done', description: 'New' }), 12))
  answers.set('GET /sync/changes', { from: 10, to: 12, rows: { issue: [issue('1', { status: 'done', assigneeId: 'ada' })] } })
  const detail = () => draw(() => hooks.useIssueDetail('ENG-1')).issue
  assert.equal(detail().description, 'Text')

  /** Whether the browser asks before it leaves the page. */
  const asks = () => !page.dispatchEvent(new Event('beforeunload', { cancelable: true }))
  assert.equal(asks(), false)
  const change = draw(() => hooks.useUpdateIssue('ENG-1')).mutateAsync({ statusId: 'done', description: 'New' })
  await Promise.resolve()
  assert.equal(asks(), true)
  assert.deepEqual([detail().status, detail().description], ['done', 'New'])
  assert.equal((await change).id, '1')
  assert.equal(asks(), false)
  assert.deepEqual(asked, [{ path: 'PATCH /issues/1', viewer: 'ada.team', body: { statusId: 'done', description: 'New' } }])
  assert.equal(queryClient.getQueryData(issueQuery('ENG-1').queryKey).description, 'New')
  await new Promise((resolve) => setTimeout(resolve, 1700))
  assert.ok(asked.some(({ path }) => path.startsWith('GET /sync/changes?since=10&')), JSON.stringify(asked))
  assert.deepEqual([detail().status, sync.running().copy.isWaiting()], ['done', false])
  assert.equal(queryClient.getQueryState(issueQuery('ENG-1').queryKey).isInvalidated, true, 'its page is read again')
})

test('offline, a change fails at once and is not sent once the connection is back', async () => {
  network.isOnline = false
  page.dispatchEvent(new Event('offline'))
  assert.equal(draw(hooks.useSyncStatus).isLive, false)
  await assert.rejects(draw(() => hooks.useUpdateIssue('1')).mutateAsync({ title: 'Lost' }), ConnectionError)
  assert.equal(draw(() => hooks.useIssue('1')).title, 'Issue 1')
  answers.set('GET /sync/changes', { from: 12, to: 12 })
  network.isOnline = true
  page.dispatchEvent(new Event('online'))
  await settle()
  assert.deepEqual(asked.map(({ path }) => path.split('?')[0]), ['GET /sync/changes'])
  assert.equal(draw(hooks.useSyncStatus).isLive, true)
})

test('a new issue is there by its own id before it is saved, with its description', async () => {
  let answer!: () => void
  answers.set('POST /issues', async () => {
    await new Promise<void>((resolve) => (answer = resolve))
    return versioned(wire('x', { id, key: 'ENG-4', title: 'New', description: 'Why' }), 13)
  })
  const id = hooks.newIssueId()
  const change = draw(hooks.useCreateIssue).mutateAsync({ id, teamId: 'eng', title: 'New', description: 'Why' })
  await settle()
  const shown = () => draw(() => hooks.useIssueDetail(id))
  assert.deepEqual([shown().issue.key, shown().issue.description, shown().isRead], ['ENG-3', 'Why', true])
  answer()
  assert.equal((await change).key, 'ENG-4')
  assert.deepEqual([shown().issue.key, shown().issue.description, shown().isRead], ['ENG-4', 'Why', true])
  assert.deepEqual(asked.filter(({ path }) => path.includes('/issues')).map(({ path }) => path), ['POST /issues'])
  streams.at(-1)!.send('change', { from: 12, to: 13, rows: { issue: [issue(id, { key: 'ENG-4', title: 'New', createdAt: issue('1').createdAt })] } })
  assert.equal(sync.running().copy.isWaiting(), false)
})

test('the session is read again when whoever is signed in gets another role, and not for anyone else', async () => {
  const { useIsGuest } = await modules.load('session.ts')
  assert.equal(draw(useIsGuest), false)
  answers.set('GET /auth/session', { ...session, role: 'guest' })
  streams.at(-1)!.send('change', { from: 13, to: 14, rows: { member: [member('ada', { role: 'guest' }), member('ben')] } })
  await settle()
  assert.deepEqual(asked.map(({ path }) => path), ['GET /auth/session'])
  assert.equal(draw(useIsGuest), true)
})

test('the theme is what was chosen last, here or elsewhere', async () => {
  const { currentTheme, showTheme, startTheme } = await modules.load('theme.ts')
  const [nord, ayu, mint] = ['nord', 'ayu', 'mint'].map((id) => ({ id, name: id, type: 'dark', colors: {} }))
  const shown = () => [currentTheme.get().id, JSON.parse(stored.get('sprout.theme')!).theme.id]
  const change = (version: number, theme: object) => streams.at(-1)!.send('change', { from: version - 1, to: version, rows: { preferences: [{ id: 'ada', theme, importedTheme: null }] } })
  change(15, nord)
  assert.deepEqual(shown(), ['nord', 'nord'])

  let version = 15
  answers.set('PATCH /account/preferences', () => versioned(null, ++version))
  const { mutateAsync } = draw(hooks.useSetTheme)
  const saved = [mutateAsync({ theme: ayu }), mutateAsync({ theme: mint })]
  await Promise.resolve()
  assert.deepEqual(shown(), ['mint', 'mint'])
  await Promise.all(saved)
  change(16, ayu)
  assert.deepEqual(shown(), ['mint', 'mint'])
  change(17, mint)
  assert.deepEqual(shown(), ['mint', 'mint'])

  startTheme()
  stored.set('sprout.theme', JSON.stringify({ theme: ayu, vars: {} }))
  const tell = () => page.dispatchEvent(Object.assign(new Event('storage'), { key: 'sprout.theme' }))
  tell()
  assert.equal(currentTheme.get().id, 'mint', 'a page in view goes by the account')
  shownPage.hidden = true
  tell()
  assert.equal(currentTheme.get().id, 'ayu')
  page.dispatchEvent(new Event('offline'))
  assert.deepEqual(shown(), ['ayu', 'ayu'])
  shownPage.hidden = false
  page.dispatchEvent(new Event('online'))
  answers.set('GET /sync/changes', { from: 17, to: 17 })
  await settle()
  assert.deepEqual(shown(), ['mint', 'mint'], 'back in view, it goes by the account again')

  answers.set('GET /sync/changes', () => new Promise(() => {}))
  shownPage.dispatchEvent(new Event('visibilitychange'))
  showTheme(ayu)
  answers.set('PATCH /issues/1', () => versioned(wire('1'), 18))
  await draw(() => hooks.useUpdateIssue('ENG-1')).mutateAsync({ title: 'Other' })
  assert.deepEqual(shown(), ['ayu', 'ayu'], 'another change says nothing about the theme')
  answers.set('PATCH /account/preferences', Response.json({ error: { code: 'invalid', message: 'No.' } }, { status: 400 }))
  const refused = draw(hooks.useSetTheme).mutateAsync({ theme: nord })
  await Promise.resolve()
  assert.deepEqual([shown(), sync.running().engine.isBehind()], [['nord', 'nord'], true])
  await assert.rejects(refused)
  assert.deepEqual(shown(), ['mint', 'mint'])
  answers.set('GET /sync/changes', { from: 17, to: 17 })
})

test('what was saved is there after a reload, and gone after signing out', async () => {
  await settle()
  assert.deepEqual(storage.names(), ['sprout.sync.ada.team'])
  assert.deepEqual(storage.rows('sprout.sync.ada.team', 'state')[0].version, 17)
  assert.equal(JSON.parse(stored.get('sprout.session')!).user.id, 'ada')
  let answer!: () => void
  answers.set('PATCH /account/preferences', () => new Promise((resolve) => (answer = () => resolve(versioned(null, 18)))))
  const late = draw(hooks.useSetTheme).mutateAsync({ theme: null })
  await settle()
  await sync.leave()
  await settle()
  assert.deepEqual([storage.names(), stored.has('sprout.session'), streams.at(-1)!.isOpen], [[], false, false])
  queryClient.setQueryData(sessionQuery.queryKey, null)
  assert.equal(draw(hooks.useIssues), undefined)
  const { currentTheme, showTheme } = await modules.load('theme.ts')
  showTheme({ id: 'bo', name: 'Bo', type: 'dark', colors: {} })
  answer()
  await Promise.allSettled([late])
  assert.equal(currentTheme.get().id, 'bo', 'what ends after someone left is not shown')
})
