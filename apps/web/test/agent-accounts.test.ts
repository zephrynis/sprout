/**
 * What the account page shows when an answer from before a change arrives after it: the hooks that the
 * page uses, with the real query library and a pretend API. Vite loads them, as it does for the app.
 */
import assert from 'node:assert/strict'
import { fileURLToPath } from 'node:url'
import { after, afterEach, beforeEach, test } from 'node:test'
import { QueryClient, QueryClientProvider, QueryObserver } from '@tanstack/react-query'
import { createElement } from 'react'
import { renderToString } from 'react-dom/server'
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
const { agentAccountsQuery, useCancelAgentSignIn, useDismissAgentSignIn, useStartAgentSignIn } =
  await vite.ssrLoadModule('/src/lib/api/queries.ts')

const page = (count: number, state: string | null) => ({
  installed: true,
  claude: {
    revision: `someone.${count}`,
    status: 'disconnected',
    kind: null,
    expiresAt: null,
    signIn: state && { id: 'one', state, output: '' },
  },
  codex: null,
})

let client: QueryClient
let close: () => void
/** Requests for the page that have not been answered yet. */
let asked: ((answer: object) => void)[]
let changed: object
const realFetch = globalThis.fetch

beforeEach(() => {
  asked = []
  client = new QueryClient()
  client.mount()
  globalThis.fetch = async (_input, init) => {
    if ((init?.method ?? 'GET') !== 'GET') return Response.json(changed)
    return Response.json(await new Promise<object>((resolve) => asked.push(resolve)))
  }
})
afterEach(() => {
  close()
  client.unmount()
  client.clear()
  globalThis.fetch = realFetch
})

const settle = () => new Promise((resolve) => setTimeout(resolve, 20))

/** The hook as a component gets it. */
function use(hook: () => { mutateAsync: (input: unknown) => Promise<unknown> }) {
  let result!: ReturnType<typeof hook>
  const Component = () => {
    result = hook()
    return null
  }
  renderToString(createElement(QueryClientProvider, { client }, createElement(Component)))
  return result
}

for (const [name, hook, input, before, now] of [
  ['starting', useStartAgentSignIn, { agent: 'claude', method: 'subscription', revision: 'someone.0' }, page(0, null), page(1, 'waiting')],
  ['cancelling', useCancelAgentSignIn, { agent: 'claude', revision: 'someone.1' }, page(1, 'waiting'), page(1, 'cancelled')],
  ['dismissing', useDismissAgentSignIn, { agent: 'claude', revision: 'someone.1' }, page(1, 'cancelled'), page(2, null)],
] as const) {
  test(`${name}: an answer from before it does not replace what it led to`, async () => {
    client.setQueryData(agentAccountsQuery.queryKey, before)
    const observer = new QueryObserver<object>(client, agentAccountsQuery)
    close = observer.subscribe(() => {})
    await settle()
    assert.equal(asked.length, 1, 'the page is being asked for')

    changed = now
    await use(hook).mutateAsync(input)
    assert.deepEqual(observer.getCurrentResult().data, now)
    asked[0]!(before)
    await settle()
    assert.deepEqual(observer.getCurrentResult().data, now)

    // What is asked for after it counts again.
    const later = page(3, null)
    void observer.refetch()
    await settle()
    asked[1]!(later)
    await settle()
    assert.deepEqual(observer.getCurrentResult().data, later)
  })
}
