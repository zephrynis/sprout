/** The inbox, pull requests and agents with a copy of the workspace: what they ask for, and what they show without asking. */
import assert from 'node:assert/strict'
import { after, beforeEach, test } from 'node:test'
import { QueryClientProvider, QueryObserver } from '@tanstack/react-query'
import { RouterProvider, createMemoryHistory, createRootRoute, createRouter } from '@tanstack/react-router'
import { type ReactNode, createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { day, everything, issue, member, news, openModules, pull, repository, team } from './sync-helpers.ts'

const session = { user: { id: 'ada', name: 'Ada', email: '' }, workspace: { id: 'team', name: 'Team', slug: 'team' }, role: 'owner', isAdmin: false, hasPassword: true }
const asked: string[] = []
/** What the API answers, by method and path. A function makes the answer at the time. */
const answers = new Map<string, unknown>()
const streams: Stream[] = []

class Stream extends EventTarget {
  onerror = null
  constructor() {
    super()
    streams.push(this)
  }
  close() {}
  send(data: object) {
    this.dispatchEvent(new MessageEvent('change', { data: JSON.stringify(data) }))
  }
}
const nothing = { getItem: () => null, setItem() {}, removeItem() {} }
const page = Object.assign(new EventTarget(), {
  setTimeout, clearTimeout, setInterval, clearInterval, localStorage: nothing, sessionStorage: nothing, matchMedia: () => ({ matches: false, addEventListener() {} }), location: { hostname: 'sprout.example.com', pathname: '/', search: '' },
})
Object.assign(globalThis, { window: page, document: Object.assign(new EventTarget(), { visibilityState: 'visible' }), EventSource: Stream })
Object.defineProperty(globalThis, 'navigator', { value: { onLine: true }, configurable: true })
globalThis.fetch = async (input, init) => {
  const path = `${init?.method ?? 'GET'} ${String(input).replace('/api', '')}`
  asked.push(path)
  const known = [...answers].find(([start]) => path.startsWith(start))?.[1]
  const answer = typeof known === 'function' ? await known() : known
  if (answer instanceof Response) return answer
  return answer === undefined ? Response.json({ error: { code: 'not_found', message: path } }, { status: 404 }) : Response.json(answer)
}

const modules = await openModules()
const { queryClient } = await modules.load('query-client.ts')
const { sync } = await modules.load('sync/browser.ts')
const { issueQuery, sessionQuery } = await modules.load('api/queries.ts')
const { hostAccountQuery, pullRequestQuery, useLinkIssue } = await modules.load('api/pull-requests.ts')
const { agentRunQuery, protectionQuery, runProtectionQuery, unclearPushQuery, useLetAgentsIn } = await modules.load('api/agents.ts')
const { InboxPage } = await modules.load('../components/inbox/inbox-page.tsx')
const { IssuePreview } = await modules.load('../components/inbox/issue-preview.tsx')
const { PullRequestsPage } = await modules.load('../components/pull-requests/pull-requests-page.tsx')
const { PullRequestPage } = await modules.load('../components/pull-requests/pull-request-page.tsx')
const { RunPage } = await modules.load('../components/agents/run-page.tsx')
const { PullProperties } = await modules.load('../components/pull-requests/pull-properties.tsx')
const { IssuePullRequests } = await modules.load('../components/pull-requests/issue-pull-requests.tsx')
const { IssueRelations } = await modules.load('../components/issues/issue-relations.tsx')
const { useChangeIssues } = await modules.load('../components/issues/change-issues.ts')
const { useIssue, useNotifications, useSetRelation } = await modules.load('sync/index.ts')
after(() => {
  sync.stop()
  queryClient.clear()
  return modules.close()
})
beforeEach(() => void asked.splice(0))

const settle = () => new Promise((resolve) => setTimeout(resolve, 40))
const provide = (child: ReactNode) => renderToStaticMarkup(createElement(QueryClientProvider, { client: queryClient }, child))
/** The words on a page that is drawn now. */
async function show(component: any, props: object = {}) {
  const route = createRootRoute({ component: () => createElement(component, { onOpenNavigation() {}, ...props }) })
  const router = createRouter({ routeTree: route, history: createMemoryHistory({ initialEntries: ['/'] }) })
  await router.load()
  return provide(createElement(RouterProvider as any, { router })).replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ')
}
/** What a component gets from a hook that is drawn now. */
function draw(hook: () => any) {
  let result: any
  provide(createElement(() => ((result = hook()), null)))
  return result
}
/** Keeps something on the page, so that it is read again when it may have changed. */
const watch = (options: object) => new QueryObserver(queryClient, options as any).subscribe(() => {})
const list = (view: string) => show(PullRequestsPage, { view, onView() {} })
const detail = (id: string, more = {}) => {
  const { repositoryId: _repositoryId, issueIds: _issueIds, ...row } = pull(id, more) as any
  return { ...row, repository: { id: 'web', name: 'acme/web' }, integration: repository('web').integration, sourceBranch: 'topic', targetBranch: 'main', headSha: 'abcdef0', changedFiles: 1, mergedAt: null, closedAt: null, syncedAt: day(1), isMerging: false, issues: [], ...more }
}
const ref = (id: string, title = `Issue ${id}`) => ({ id, key: `ENG-${id}`, title, status: 'todo' })
const run = (more = {}) => ({
  id: 'r', kind: 'work', issueKey: 'ENG-1', review: null, agent: { name: 'claude', title: 'Claude Code', model: null }, issue: { key: 'ENG-1', title: 'Issue 1' }, state: 'working', stage: null, isStopping: false, starter: { id: 'ada', name: 'Ada' }, endReason: null, needs: null, canManage: true,
  hasUnclearPush: false, warnings: [], canPublish: true, usualMinutes: 60, follows: null, canOpen: 0, repositories: [{ id: 'web', name: 'acme/web', isPrivate: false, pullRequests: [] }], createdAt: day(1), startedAt: day(1), endedAt: null, ...more,
})
const change = (data: object) => {
  streams.at(-1)!.send(data)
  return settle()
}
const about = (path: string) => asked.filter((one) => one.startsWith(path))

test('without a copy, pages are loading, and say so if it cannot be read', async () => {
  answers.set('GET /auth/session', session)
  answers.set('GET /pull-requests/account', { hasAccount: true, accounts: [{ integrationId: 'github', accountId: '7' }] })
  await queryClient.fetchQuery(sessionQuery)
  await queryClient.fetchQuery(hostAccountQuery)
  assert.match(await show(InboxPage), /Loading your inbox/)
  sync.start()
  await settle()
  assert.match(await show(InboxPage), /Notifications could not be loaded.*Try again/)
  assert.match(await list('all'), /Pull requests could not be loaded.*Try again/)
})

test('the inbox and the lists of pull requests are drawn from the copy alone', async () => {
  answers.set('GET /sync/bootstrap', everything({
    team: [team('eng')],
    member: [member('ada')],
    issue: [issue('1'), issue('2')],
    repository: [repository('web')],
    pull: [pull('a', { title: 'Mine', author: { id: '7', name: 'ada-l' } }), pull('b', { number: 2, title: 'Theirs', reviewers: [{ id: '7', name: 'ada-l', state: 'pending' }] }), pull('c', { number: 3, title: 'Old', state: 'merged' })],
    notification: [news('n', { type: 'comment', eventId: 'x', actor: { id: 'ben', name: 'Ben' }, excerpt: 'Look at **this**' }), news('m', { type: 'pull_request', event: 'merged', actor: null, pullRequestId: 'c' })],
  }))
  sync.running().engine.retry()
  await settle()
  asked.splice(0)
  const inbox = await show(InboxPage)
  assert.match(inbox, /Unread 2/)
  assert.match(inbox, /Ben commented .* ENG-1 Issue 1 Look at this/)
  assert.match(inbox, /#3 Old/)
  const titles = async (view: string) => (await list(view)).match(/Mine|Theirs|Old/g)
  assert.deepEqual([await titles('review'), await titles('created'), await titles('all')], [['Theirs'], ['Mine'], ['Theirs', 'Mine']])
  assert.deepEqual(asked, [])
})

test('the preview of an issue shows what is known at once, and the whole comment once it is read', async () => {
  const preview = () => show(IssuePreview, { notification: draw(useNotifications).find(({ id }: { id: string }) => id === 'n') })
  const early = await preview()
  assert.match(early, /Team eng .*Look at.*this.*Issue 1.*Todo.*Unassigned/)
  assert.doesNotMatch(early, /No description/)
  const said = (id: string, actor: string, body: string) => ({ id, type: 'commented', actor: { id: actor, name: actor }, agentRunId: null, createdAt: day(1), target: null, body, attachments: [], replies: [] })
  answers.set('GET /issues/ENG-1', {
    ...issue('1'), description: 'Why', assignee: null, project: null, labels: [], parent: null, subIssues: [], subIssueCount: 0, subIssueDoneCount: 0, linkedPullRequests: [], blockedBy: [], blocking: [], related: [],
    activity: [said('x', 'Ben', 'Look at **this**, all of it'), said('y', 'Ben', 'Something else')],
  })
  await queryClient.fetchQuery(issueQuery('ENG-1'))
  assert.match(await preview(), /Look at.*this.*, all of it.*Issue 1.*Why.*Recent activity/)
})

test('a pull request shows what the copy has of it while it is being read', async () => {
  assert.match(await show(PullRequestPage, { pullRequestId: 'a', tab: 'overview' }), /acme\/web #1 Mine Open ada-l opened it/)
  assert.doesNotMatch(await show(PullRequestPage, { pullRequestId: 'gone', tab: 'overview' }), /acme/)
})

test('an issue that is linked shows on both pages, and a new title of it without reading the pull request again', async () => {
  answers.set('GET /pull-requests/a', () => detail('a', { title: 'Mine', issues: [ref('1')] }))
  answers.set('PUT /pull-requests/a/issues/1', detail('a', { title: 'Mine', issues: [ref('1')] }))
  const stop = watch(pullRequestQuery('a'))
  await draw(useLinkIssue).mutateAsync({ pullRequestId: 'a', issueId: '1', linked: true })
  const shown = () => show(PullProperties, { pull: queryClient.getQueryData(pullRequestQuery('a').queryKey), actions: { can: () => undefined } })
  assert.match(await shown(), /ENG-1 Issue 1/)

  await change({ from: 10, to: 11, rows: { pull: [pull('a', { title: 'Mine', author: { id: '7', name: 'ada-l' }, issueIds: ['1'] })] } })
  assert.match(await show(IssuePullRequests, { issue: draw(() => useIssue('ENG-1')) }), /#1 Mine/)
  assert.match(await list('created'), /Mine .*ENG-1/)
  asked.splice(0)
  await change({ from: 11, to: 12, rows: { issue: [issue('1', { title: 'Renamed' })] } })
  assert.match(await shown(), /ENG-1 Renamed/)
  assert.deepEqual(asked, [])
  stop()
})

test('relations show on both issues, and what was changed about them can be undone unless it was changed again', async () => {
  const at = (id: string) => show(IssueRelations, { issue: draw(() => useIssue(`ENG-${id}`)) })
  const relate = (type: string | null) => draw(useChangeIssues).setRelation(draw(() => useIssue('ENG-1')), { id: '2', key: 'ENG-2' }, type)
  const answer = (method: string) => answers.set(`${method} /issues/1/relations/2`, { ...issue('1'), description: '', assignee: null, project: null, labels: [], parent: null, subIssueCount: 0, subIssueDoneCount: 0 })
  answer('PUT')
  answer('DELETE')
  assert.match(await at('1'), /No blockers or related issues/)
  relate('related')
  await settle()
  relate('blocked_by')
  await settle()
  assert.match(await at('1'), /Blocked by ENG-2 Issue 2/)
  assert.match(await at('2'), /Blocking ENG-1/)

  draw(useChangeIssues).undo()
  await settle()
  assert.match(await at('2'), /Related to ENG-1/)
  assert.deepEqual(asked, Array(3).fill('PUT /issues/1/relations/2'))
  // Someone else removes it, so there is nothing left to undo.
  await draw(useSetRelation).mutateAsync({ id: '1', otherId: '2', type: null })
  draw(useChangeIssues).undo()
  await settle()
  assert.match(await at('1'), /No blockers or related issues/)
  assert.equal(asked.length, 4)
})

test('a run is read again when it changes, and not what the code host or a person was asked about it', async () => {
  answers.set('GET /agents/runs/r/protection', [])
  answers.set('GET /agents/runs/r/unclear-push', { id: 'p', repository: 'acme/web', canSettle: true, branches: [] })
  answers.set('GET /agents/runs/r', () => run())
  answers.set('GET /agents/protection', {})
  const stops = [agentRunQuery('r', 'ada.team'), runProtectionQuery('r', 1, 'ada.team'), unclearPushQuery('r', 'ada.team'), protectionQuery('ada.team')].map(watch)
  await settle()
  assert.match(await show(RunPage, { runId: 'r' }), /Renamed Working/)
  asked.splice(0)
  await change({ from: 12, to: 13, touched: { run: ['r'] } })
  assert.deepEqual(about('GET /agents'), ['GET /agents/runs/r'])

  answers.set('DELETE /agents/excluded-repositories/e', () => new Response(null, { status: 204 }))
  asked.splice(0)
  await draw(useLetAgentsIn).mutateAsync('e')
  assert.equal(about('GET /agents/protection').length, 1, 'one that agents may use from now on has rules to read')
  for (const stop of stops) stop()
})
