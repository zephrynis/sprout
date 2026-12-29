/** Changing an issue in a list again before the first change is saved. */
import assert from 'node:assert/strict'
import { fileURLToPath } from 'node:url'
import { after, beforeEach, describe, test } from 'node:test'
import { setImmediate as tick } from 'node:timers/promises'
import { MutationObserver, QueryClient } from '@tanstack/react-query'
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
const { listedIssueMutation } = await vite.ssrLoadModule('/src/lib/api/queries.ts')

const LIST = ['issues', 'list', 'all']
type Listed = { key: string; status: string; priority: string }
type Request = { key: string; patch: Partial<Listed>; succeed: () => void; fail: () => void }

let client: QueryClient
let requests: Request[]
let change: (key: string, patch: Partial<Listed>) => Promise<string>

beforeEach(() => {
  client = new QueryClient()
  client.setQueryData(LIST, [
    { key: 'A-1', status: 'todo', priority: 'low' },
    { key: 'A-2', status: 'todo', priority: 'low' },
  ])
  requests = []
  const save = (key: string, patch: Partial<Listed>) =>
    new Promise((resolve, reject) => {
      requests.push({ key, patch, succeed: () => resolve({ key, ...patch }), fail: () => reject(new Error('offline')) })
    })
  // One observer for all of them, as on the board.
  const observer = new MutationObserver(client, listedIssueMutation(client, save))
  change = (key, patch) => observer.mutate({ key, patch } as never).then(() => 'saved', () => 'failed')
})

const shown = (key = 'A-1') => client.getQueryData<Listed[]>(LIST)?.find((issue) => issue.key === key)
const isStale = () => client.getQueryState(LIST)?.isInvalidated

describe('two changes to the same field', () => {
  test('are sent one after another', async () => {
    const first = change('A-1', { status: 'in_progress' })
    const second = change('A-1', { status: 'done' })
    await tick()
    assert.deepEqual(requests.map(({ patch }) => patch.status), ['in_progress'])
    assert.equal(shown()?.status, 'done')
    requests[0].succeed()
    assert.equal(await first, 'saved')
    await tick()
    assert.deepEqual(requests.map(({ patch }) => patch.status), ['in_progress', 'done'])
    assert.equal(shown()?.status, 'done')
    assert.equal(isStale(), false, 'the list is not read anew before the second is saved')
    requests[1].succeed()
    assert.equal(await second, 'saved')
    assert.equal(shown()?.status, 'done')
    assert.equal(isStale(), true)
  })

  test('the first failing leaves the second', async () => {
    const first = change('A-1', { status: 'in_progress' })
    const second = change('A-1', { status: 'done' })
    await tick()
    requests[0].fail()
    assert.equal(await first, 'failed')
    assert.equal(shown()?.status, 'done')
    await tick()
    requests[1].succeed()
    assert.equal(await second, 'saved')
    assert.equal(shown()?.status, 'done')
  })

  test('both failing brings back what was there before them', async () => {
    const first = change('A-1', { status: 'in_progress' })
    const second = change('A-1', { status: 'done' })
    await tick()
    requests[0].fail()
    await first
    await tick()
    requests[1].fail()
    assert.equal(await second, 'failed')
    assert.equal(shown()?.status, 'todo')
  })

  test('the second failing brings back the first, which was saved', async () => {
    const first = change('A-1', { status: 'in_progress' })
    const second = change('A-1', { status: 'done' })
    await tick()
    requests[0].succeed()
    await first
    await tick()
    requests[1].fail()
    await second
    assert.equal(shown()?.status, 'in_progress')
  })
})

test('a failure undoes only the fields of that change', async () => {
  const first = change('A-1', { status: 'done' })
  const second = change('A-1', { priority: 'high' })
  await tick()
  requests[0].fail()
  await first
  assert.deepEqual(shown(), { key: 'A-1', status: 'todo', priority: 'high' })
  await tick()
  requests[1].succeed()
  await second
  assert.deepEqual(shown(), { key: 'A-1', status: 'todo', priority: 'high' })
})

test('changes to different issues do not wait for each other', async () => {
  const first = change('A-1', { status: 'done' })
  const second = change('A-2', { status: 'done' })
  await tick()
  assert.deepEqual(requests.map(({ key }) => key), ['A-1', 'A-2'])
  requests[1].succeed()
  await second
  requests[0].fail()
  await first
  assert.equal(shown('A-1')?.status, 'todo')
  assert.equal(shown('A-2')?.status, 'done')
})
