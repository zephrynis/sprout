/** Whose copy is shown and kept, as people sign in and out in this tab and in others. With the real query library. */
import assert from 'node:assert/strict'
import { after, afterEach, beforeEach, test } from 'node:test'
import { QueryClient, QueryObserver } from '@tanstack/react-query'
import { openModules } from './sync-helpers.ts'

const modules = await openModules()
after(() => modules.close())
const { followSession } = await modules.load('sync/follow.ts')
const { createLastSession } = await modules.load('sync/last-session.ts')
const { createDoubt, watchViewer } = await modules.load('viewer-change.ts')
const { sessionQuery, workspacesQuery } = await modules.load('api/queries.ts')

const as = (user: string, workspace = 'team') => ({ user: { id: user, name: user, email: '' }, workspace: { id: workspace, name: workspace, slug: '' }, role: 'member', isAdmin: false, hasPassword: true })
type Session = ReturnType<typeof as>

/** What all tabs of the browser share. */
let session: Session | null
let isDown: boolean
let stored: Map<string, string>
let saved: Set<string>
let joined: string[]
let closing: (() => void)[]
const realFetch = globalThis.fetch

beforeEach(() => {
  session = as('ada')
  isDown = false
  stored = new Map()
  saved = new Set()
  joined = ['team', 'other']
  closing = []
  globalThis.fetch = async (input) => {
    if (isDown) throw new TypeError('Failed to fetch')
    const refused = Response.json({ error: { code: 'unauthorized', message: 'No.' } }, { status: 401 })
    if (!session) return refused
    return Response.json(String(input).endsWith('/workspaces') ? joined.map((id) => ({ id })) : session)
  }
})
afterEach(() => {
  for (const close of closing) close()
  globalThis.fetch = realFetch
})

const settle = () => new Promise((resolve) => setTimeout(resolve, 30))
const storage = () => ({ getItem: (key: string) => stored.get(key) ?? null, setItem: (key: string, value: string) => void stored.set(key, value), removeItem: (key: string) => void stored.delete(key) }) as unknown as Storage

/** A tab as `main.tsx` sets it up. `isApp`: it shows a page for people who are signed in. */
async function openTab({ isApp = true, tabs = [] as any[] } = {}) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  client.mount()
  const lastSession = createLastSession(storage)
  const engines: string[] = []
  const sync = followSession({
    client,
    lastSession,
    create: (viewer: string) => ({
      viewer,
      engine: { start: async () => (engines.push(`start ${viewer}`), saved.add(viewer)), stop: () => engines.push(`stop ${viewer}`), resume: () => engines.push(`resume ${viewer}`), look: () => {} },
    }),
    deleteSaved: async (isMeant: (viewer: string) => boolean) => {
      for (const viewer of [...saved]) if (isMeant(viewer)) saved.delete(viewer)
    },
  })
  const last = lastSession.recall()
  const shown: unknown[] = []
  if (isApp && last) {
    client.setQueryData(sessionQuery.queryKey, last, { updatedAt: 0 })
    shown.push(last.user.id)
  }
  const channel: any = { onmessage: null, told: [] as string[], postMessage: (data: string) => (channel.told.push(data), tabs.filter((tab) => tab !== channel).forEach((tab) => setTimeout(() => tab.onmessage?.({ data })))) }
  tabs.push(channel)
  const doubt = createDoubt()
  let reloads = 0
  closing.push(watchViewer(client, channel, doubt, () => reloads++), sync.stop, () => (client.unmount(), client.clear()))
  if (isApp && (last || (await client.ensureQueryData(sessionQuery)))) sync.start()
  closing.push(new QueryObserver(client, sessionQuery).subscribe(() => {}))
  return { client, sync, doubt, engines, shown, told: channel.told as string[], reloads: () => reloads, running: () => sync.running()?.viewer ?? null }
}
const remembered = () => createLastSession(storage).recall()?.user.id ?? null

test('there is only an engine where someone who is signed in needs it', async () => {
  const signIn = await openTab({ isApp: false })
  await settle()
  assert.deepEqual([signIn.engines, remembered()], [[], 'ada'])
  signIn.sync.start()
  signIn.sync.start()
  assert.deepEqual(signIn.engines.filter((one) => one.startsWith('start')), ['start ada.team'])
})

test('a reload shows the last one before the answer comes, and says nothing to other tabs about it', async () => {
  const tabs: any[] = []
  await openTab({ tabs })
  await settle()
  const asked = promiseOfSession()
  const tab = await openTab({ tabs })
  assert.deepEqual([tab.shown, tab.running(), tab.told], [['ada'], 'ada.team', []])
  asked.answer()
  await settle()
  assert.deepEqual([tab.running(), tab.reloads(), tab.told, tab.doubt.get()], ['ada.team', 0, [], false])
})
/** Holds back answers until it is told otherwise. */
function promiseOfSession() {
  let answer = () => {}
  const held = new Promise<void>((resolve) => (answer = resolve))
  const fetchNow = globalThis.fetch
  globalThis.fetch = async (...request) => {
    await held
    return fetchNow(...request)
  }
  return { answer }
}

test('a reload offline shows the last one for as long as nobody says otherwise', async () => {
  await openTab()
  await settle()
  isDown = true
  const tab = await openTab()
  await settle()
  assert.deepEqual([tab.running(), tab.reloads(), remembered()], ['ada.team', 0, 'ada'])
})

test('the answer is someone else: the page is loaded anew, and the copy of the one before is gone', async () => {
  await openTab()
  await settle()
  session = as('ben')
  const tab = await openTab()
  assert.equal(tab.running(), 'ada.team')
  await settle()
  assert.equal(tab.reloads(), 1)
  assert.deepEqual([remembered(), [...saved]], ['ben', ['ben.team']])
  assert.ok(tab.engines.includes('stop ada.team'))
})

test('the session has expired: the page is loaded anew once and then asks first, and the copy is kept', async () => {
  await openTab()
  await settle()
  session = null
  const tab = await openTab()
  await settle()
  assert.deepEqual([tab.reloads(), tab.running(), remembered(), [...saved]], [1, null, null, ['ada.team']])
  const next = await openTab()
  await settle()
  assert.deepEqual([next.shown, next.reloads(), next.running()], [[], 0, null])
})

test('signing out here deletes every copy and forgets who it was, before the API ends the stream', async () => {
  const tab = await openTab()
  saved.add('ada.other')
  const left = tab.sync.leave()
  // What was on the page stays there until the session is gone.
  assert.deepEqual([tab.engines.at(-1), tab.running(), remembered()], ['stop ada.team', 'ada.team', null])
  await left
  assert.deepEqual([...saved], [])
  tab.client.clear()
  tab.client.setQueryData(sessionQuery.queryKey, null)
  await settle()
  assert.deepEqual([tab.running(), tab.reloads(), remembered(), [...saved]], [null, 0, null, []])
})

test('signing out in another tab', async () => {
  const tabs: any[] = []
  const [here, there] = [await openTab({ tabs }), await openTab({ tabs })]
  await settle()
  session = null
  await here.sync.leave()
  here.client.setQueryData(sessionQuery.queryKey, null)
  await settle()
  assert.deepEqual([there.running(), there.reloads(), here.reloads()], [null, 1, 0])
})

test('opening another workspace here goes on with its copy, and keeps the other one', async () => {
  const tab = await openTab()
  session = as('ada', 'other')
  tab.client.setQueryData(sessionQuery.queryKey, session)
  await settle()
  assert.deepEqual([tab.engines, tab.reloads(), [...saved]], [['start ada.team', 'stop ada.team', 'start ada.other'], 0, ['ada.team', 'ada.other']])
})

test('the copy of a workspace someone is no longer in is deleted once that is known', async () => {
  const tab = await openTab()
  for (const viewer of ['ada.other', 'ada.left']) saved.add(viewer)
  await tab.client.fetchQuery(workspacesQuery)
  assert.deepEqual([...saved], ['ada.team', 'ada.other'])
})

test('doubt raised by the engine takes the page away until it is known who is signed in', async () => {
  const tab = await openTab()
  await settle()
  tab.doubt.raise()
  assert.equal(tab.doubt.get(), true)
  await settle()
  assert.deepEqual([tab.doubt.get(), tab.engines.at(-1), tab.reloads()], [false, 'resume ada.team', 0])
  session = as('ben')
  tab.doubt.raise()
  await settle()
  assert.deepEqual([tab.doubt.get(), tab.reloads(), tab.running()], [true, 1, 'ben.team'])
})

test('without storage, or with something else in it, nobody is remembered', () => {
  const blocked = createLastSession(() => {
    throw new DOMException('Blocked.', 'SecurityError')
  })
  blocked.remember(as('ada'))
  blocked.forget()
  assert.equal(blocked.recall(), null)
  for (const text of ['{', '7', '{"user":{}}', 'null']) {
    stored.set('sprout.session', text)
    assert.equal(remembered(), null)
  }
})
