/** That no two shortcuts are in each other's way, and what searching a menu finds first. */
import assert from 'node:assert/strict'
import { fileURLToPath } from 'node:url'
import { after, test } from 'node:test'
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
const { SHORTCUTS } = await vite.ssrLoadModule('/src/lib/shortcuts.ts')
const { findOptions } = await vite.ssrLoadModule('/src/components/ui/option-list.tsx')

const allKeys = Object.values(SHORTCUTS as Record<string, { keys: string[] }>).flatMap(({ keys }) => keys)

test('no keys belong to two shortcuts', () => {
  assert.deepEqual(allKeys.filter((keys, index) => allKeys.indexOf(keys) !== index), [])
})

test('a key that others start with does nothing by itself', () => {
  const first = allKeys.filter((keys) => keys.includes(' ')).map((keys) => keys.split(' ')[0])
  assert.deepEqual(allKeys.filter((keys) => first.includes(keys)), [])
})

test('a search needs every word, and puts what starts with it first in its group', () => {
  const options = [
    { value: 'a', label: 'Reopen session', group: 'Issues' },
    { value: 'b', label: 'Session timeout', group: 'Issues' },
    { value: 'c', label: 'Set status', group: 'Actions', isHidden: true },
  ]
  const found = (query: string) => findOptions(options, query).map(({ value }: { value: string }) => value)
  assert.deepEqual(found(''), ['a', 'b'])
  assert.deepEqual(found('session'), ['b', 'a'])
  assert.deepEqual(found('out sess'), ['b'])
  assert.deepEqual(found('set'), ['c'])
})

test('the group with the best match goes first, so that a name leads to what has it', () => {
  const options = [
    { value: 'move', label: 'Move to project › Auth hardening', group: 'ENG-1' },
    { value: 'open', label: 'Auth hardening', group: 'Projects' },
  ]
  assert.equal(findOptions(options, 'auth hardening')[0].value, 'open')
  assert.equal(findOptions(options, 'move auth')[0].value, 'move')
})
