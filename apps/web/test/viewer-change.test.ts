/**
 * Someone else signs in, or opens another workspace, in another tab: what this one read about agents goes away.
 * With the real query library, and a pretend API with one session for all tabs, as a browser has.
 */
import assert from 'node:assert/strict'
import { fileURLToPath } from 'node:url'
import { after, afterEach, beforeEach, test } from 'node:test'
import { QueryClient, QueryObserver } from '@tanstack/react-query'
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
const { agentRunQuery, runLogQuery, showRunChange } = await vite.ssrLoadModule('/src/lib/api/agents.ts')
const { sessionQuery } = await vite.ssrLoadModule('/src/lib/api/queries.ts')
const { viewerIn } = await vite.ssrLoadModule('/src/lib/session.ts')
const { watchViewer } = await vite.ssrLoadModule('/src/lib/viewer-change.ts')

const ada = { user: { id: 'ada', name: 'Ada' }, workspace: { id: 'team' } }
const ben = { user: { id: 'ben', name: 'Ben' }, workspace: { id: 'team' } }
const adaElsewhere = { user: ada.user, workspace: { id: 'other' } }
type Session = typeof ada

/** The one session of the browser. */
let session: Session | null
let sessionIsDown = false
let asked: { path: string; viewer: string | null }[]
/** Holds back answers about logs that were already made. */
let holdLogs: Promise<void> | null
let closing: (() => void)[]
const realFetch = globalThis.fetch
const idOf = (one: Session | null) => (one ? `${one.user.id}.${one.workspace.id}` : '')

beforeEach(() => {
  session = ada
  sessionIsDown = false
  asked = []
  holdLogs = null
  closing = []
  globalThis.fetch = async (input, init) => {
    const path = String(input).replace(/^\/api/, '')
    const viewer = new Headers(init?.headers).get('X-Sprout-Viewer')
    asked.push({ path, viewer })
    const fail = (status: number, code: string) => Response.json({ error: { code, message: 'No.' } }, { status })
    if (path === '/auth/session') return sessionIsDown ? fail(502, 'down') : session ? Response.json(session) : fail(401, 'unauthorized')
    if (!session) return fail(401, 'unauthorized')
    if (viewer !== idOf(session)) return fail(409, 'viewer_changed')
    // An answer is made for whoever is signed in when it is asked for.
    const from = Number(/after=(\d+)/.exec(path)?.[1] ?? 0)
    const text = `secret of ${viewer}`
    const answer = path.includes('/log')
      ? { hidden: null, hasMore: false, isOver: true, events: from < 1 ? [{ sequence: 1, at: '', kind: 'message', text }] : [], pushes: [], branches: [], startedFrom: [] }
      : { id: 'one', issueKey: 'ENG-1', state: 'done', endReason: text }
    if (path.includes('/log')) await holdLogs
    return Response.json(answer)
  }
})
afterEach(() => {
  for (const close of closing) close()
  globalThis.fetch = realFetch
})

const settle = () => new Promise((resolve) => setTimeout(resolve, 40))

/** All tabs of the browser, which hear each other but not themselves. */
function channel(tabs: any[]) {
  const mine: any = { onmessage: null, postMessage: (data: string) => tabs.filter((tab) => tab !== mine).forEach((tab) => setTimeout(() => tab.onmessage?.({ data }))) }
  tabs.push(mine)
  return mine
}

/** A tab with a run's page, whose queries follow the session as `useViewer` does. */
async function openTab(tabs: any[] | null) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  client.mount()
  let signedOut = 0
  closing.push(watchViewer(client, tabs && channel(tabs), () => signedOut++))
  const who = new QueryObserver(client, sessionQuery)
  const run = new QueryObserver<any>(client, agentRunQuery('one', ''))
  const log = new QueryObserver<any>(client, runLogQuery('one', ''))
  const follow = () => {
    run.setOptions(agentRunQuery('one', viewerIn(client)))
    log.setOptions(runLogQuery('one', viewerIn(client)))
  }
  closing.push(run.subscribe(() => {}), log.subscribe(() => {}), who.subscribe(follow), () => (client.unmount(), client.clear()))
  await settle()
  return {
    client,
    run,
    log,
    signedOut: () => signedOut,
    /** Everything about agents that is on the page or kept for it. */
    texts: () => JSON.stringify([run.getCurrentResult().data, log.getCurrentResult().data, client.getQueryCache().findAll({ queryKey: ['agents'] }).map(({ state }) => state.data)]),
  }
}
const said = (tab: Awaited<ReturnType<typeof openTab>>) => tab.log.getCurrentResult().data?.events.map(({ text }: { text: string }) => text)

for (const [what, next] of [['someone else signs in', ben], ['another workspace is opened', adaElsewhere]] as const) {
  test(`${what} in another tab: an open log goes away without anyone touching this one`, async () => {
    const tabs: any[] = []
    const first = await openTab(tabs)
    assert.deepEqual(said(first), ['secret of ada.team'])

    session = next
    await openTab(tabs)
    await settle()
    assert.deepEqual(said(first), [`secret of ${idOf(next)}`])
    assert.ok(!first.texts().includes('secret of ada.team'), first.texts())
    // From the beginning, not from where the other one had got to.
    assert.deepEqual(asked.filter(({ path }) => path.includes('/log')).map(({ path }) => path.split('after=')[1]), ['0', '0', '0'])
  })

  test(`${what}, and this tab only finds out by reading on: nothing is mixed`, async () => {
    const tab = await openTab(null)
    session = next
    await tab.log.refetch()
    await settle()
    assert.deepEqual(said(tab), [`secret of ${idOf(next)}`])
    assert.ok(!tab.texts().includes('secret of ada.team'), tab.texts())
  })
}

test('what was read goes away at once, also if it cannot be found out who is signed in', async () => {
  const tab = await openTab(null)
  session = ben
  sessionIsDown = true
  await tab.run.refetch()
  await settle()
  assert.ok(!tab.texts().includes('secret'), tab.texts())
  const before = asked.length
  await settle()
  assert.equal(asked.length, before, 'keeps asking')

  sessionIsDown = false
  await tab.client.refetchQueries({ queryKey: sessionQuery.queryKey })
  await settle()
  assert.deepEqual(said(tab), ['secret of ben.team'])
})

test('an answer that was still on its way does not bring it back', async () => {
  const tabs: any[] = []
  const tab = await openTab(tabs)
  let release = () => {}
  holdLogs = new Promise((resolve) => (release = resolve))
  void tab.log.refetch()
  await settle()
  session = ben
  tabs[0].onmessage({ data: idOf(ben) })
  await settle()
  release()
  await settle()
  assert.deepEqual(said(tab), ['secret of ben.team'])
  assert.ok(!tab.texts().includes('secret of ada.team'), tab.texts())

  // Nor does the answer to something the one before had pressed.
  showRunChange(tab.client, { id: 'one', issueKey: 'ENG-1', endReason: 'secret of ada.team' }, idOf(ada))
  assert.ok(!tab.texts().includes('secret of ada.team'), tab.texts())
})

test('someone who is back by the time it is asked goes on', async () => {
  const tabs: any[] = []
  const tab = await openTab(tabs)
  tabs[0].onmessage({ data: idOf(ben) })
  assert.ok(!tab.texts().includes('secret'))
  await settle()
  assert.deepEqual(said(tab), ['secret of ada.team'])
})

test('signing out in another tab takes it away and leaves the page', async () => {
  const tabs: any[] = []
  const tab = await openTab(tabs)
  session = null
  tabs[0].onmessage({ data: '' })
  await settle()
  assert.ok(!tab.texts().includes('secret'), tab.texts())
  assert.equal(tab.signedOut(), 1)
})

test('tabs that show the same person leave each other alone', async () => {
  const tabs: any[] = []
  await openTab(tabs)
  await openTab(tabs)
  const before = asked.length
  await settle()
  assert.equal(asked.length, before)
  assert.equal(asked.filter(({ path }) => path === '/auth/session').length, 2)
})
