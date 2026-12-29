/** That every theme leaves text readable, and what is made of the files on Open VSX. */
import assert from 'node:assert/strict'
import { readdirSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { after, beforeEach, test } from 'node:test'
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
const { contrast, parseColor, themeVariables } = await vite.ssrLoadModule('/src/lib/theme.ts')
const { BUNDLED_THEMES } = await vite.ssrLoadModule('/src/lib/bundled-themes.ts')
const { loadTheme, parseJsonc, searchExtensions } = await vite.ssrLoadModule('/src/lib/open-vsx.ts')

const files = new Map<string, unknown>()
beforeEach(() => files.clear())
globalThis.fetch = (async (url: string) => {
  const answer = files.get(decodeURI(new URL(url).pathname))
  if (answer === undefined) return new Response(null, { status: 404 })
  return new Response(typeof answer === 'string' ? answer : JSON.stringify(answer))
}) as typeof fetch

const black = [0, 0, 0]

function check(name: string, vars: Record<string, string>) {
  const between = (a: string, b: string) => contrast(parseColor(vars[a], black), parseColor(vars[b], black))
  for (const surface of ['--background', '--surface', '--surface-raised', '--surface-muted']) {
    assert.ok(between('--foreground', surface) >= 5.9, `${name}: text on ${surface}`)
    for (const color of ['--text-secondary', '--text-muted', '--link-accent', '--v2-green', '--v2-amber', '--v2-red']) {
      assert.ok(between(color, surface) >= 4.4, `${name}: ${color} on ${surface} is ${between(color, surface)}`)
    }
  }
  const [r, g, b] = parseColor(vars['--v2-red'], black)
  assert.ok(r - Math.max(g, b) > 25, `${name}: danger is ${vars['--v2-red']}`)
  assert.ok(between('--accent-foreground', '--accent') >= 4.4, `${name}: text on the accent`)
  assert.ok(between('--accent', '--surface') >= 2.9, `${name}: the accent`)
}

test('text can be read in every theme', async () => {
  const folder = new URL('.', import.meta.resolve('@shikijs/themes/nord'))
  const names = readdirSync(folder).filter((file) => file.endsWith('.mjs') && file !== 'index.mjs')
  assert.ok(names.length > 50)
  for (const file of names) check(file, themeVariables((await import(new URL(file, folder).href)).default))
  for (const theme of BUNDLED_THEMES) if (theme.colors) check(theme.name, themeVariables(theme))
})

test('a theme without colours, or with ones that make no sense, still works', () => {
  for (const type of ['dark', 'light']) {
    check(type, themeVariables({ type, colors: {} }))
    check(type, themeVariables({ type, colors: { 'editor.background': 'red;}', foreground: null, 'button.background': '#12' } }))
    check(type, themeVariables({ type, colors: { 'editor.background': '#5a5a5a', foreground: '#808080' } }))
  }
})

test('reads JSON with comments and trailing commas', () => {
  assert.deepEqual(parseJsonc('\uFEFF{ // one\n "a": "http://x, }", /* two\n */ "b": [1, 2,\n], "c": "\\"//", }'), { a: 'http://x, }', b: [1, 2], c: '"//' })
})

test('gives up at once on a file that never ends', () => {
  const start = performance.now()
  for (const open of ['\\"', '/*', '"\\\n']) assert.throws(() => parseJsonc(`{"${open.repeat(100_000)}`))
  assert.throws(() => parseJsonc(`{${'/*'.repeat(100_000)}`))
  assert.ok(performance.now() - start < 1000)
})

test('finds extensions that have colour themes', async () => {
  files.set('/api/-/search', { extensions: ['colours', 'icons', 'gone'].map((name) => ({ namespace: 'ada', name, version: '1.0.0' })) })
  files.set('/vscode/unpkg/ada/icons/1.0.0/extension/package.json', { contributes: { iconThemes: [{}] } })
  files.set('/vscode/unpkg/ada/colours/1.0.0/extension/package.json', {
    contributes: { themes: [{ label: 'Day', uiTheme: 'vs', path: './day.json' }, { label: '%night%', uiTheme: 'vs-dark', path: './themes/night.json' }, { label: 'Old', path: './old.tmTheme' }] },
  })
  const [found, ...others] = await searchExtensions('ada')
  assert.equal(others.length, 0)
  assert.deepEqual(found.themes.map(({ name, type }: { name: string; type: string }) => [name, type]), [['Day', 'light'], ['night', 'dark']])
})

test('a theme can build on another file', async () => {
  const folder = '/x/themes'
  files.set(`${folder}/base.json`, { colors: { a: '#000', b: '#000' }, tokenColors: [{ settings: { foreground: '#111' } }, {}] })
  files.set(`${folder}/top.json`, { include: './base.json', colors: { b: '#fff' }, tokenColors: [{ settings: { foreground: '#222' } }] })
  const theme = await loadTheme({ id: 'top', name: 'Top', type: 'dark', url: `https://open-vsx.org${folder}/top.json` })
  assert.deepEqual(theme.colors, { a: '#000', b: '#fff' })
  assert.deepEqual(theme.tokenColors.map(({ settings }: { settings: object }) => settings), [
    { foreground: '#111', fontStyle: undefined },
    { fontStyle: undefined },
    { foreground: '#222', fontStyle: undefined },
  ])
})

test('a light theme is light, whatever its extension says', async () => {
  files.set('/x/mango.json', { colors: { 'editor.background': '#ffe9d1' } })
  assert.equal((await loadTheme({ id: 'mango', name: 'Mango', type: 'dark', url: 'https://open-vsx.org/x/mango.json' })).type, 'light')
})

test('a theme cannot bring styles of its own', async () => {
  files.set('/x/bad.json', {
    colors: { 'editor.background': '#000}} * { display: none }', foreground: null, focusBorder: '#fff' },
    tokenColors: [{ scope: [null, 'comment'], settings: { foreground: 'red;position:fixed', background: '#000', fontStyle: 'italic' } }, { scope: null, settings: { fontStyle: null } }],
  })
  const theme = await loadTheme({ id: 'bad', name: 'Bad', type: 'dark', url: 'https://open-vsx.org/x/bad.json' })
  assert.deepEqual(theme.colors, { focusBorder: '#fff' })
  assert.deepEqual(theme.tokenColors, [{ scope: ['comment'], settings: { background: '#000', fontStyle: 'italic' } }, { scope: undefined, settings: { fontStyle: undefined } }])
})

test('a search fails if no extension could be read, other than those of VS Code itself', async () => {
  files.set('/api/-/search', { extensions: [{ namespace: 'ada', name: 'gone', version: '1.0.0' }] })
  await assert.rejects(searchExtensions('ada'))
  files.set('/api/-/search', { extensions: [{ namespace: 'vscode', name: 'theme-kimbie', version: '1.0.0' }] })
  assert.deepEqual(await searchExtensions('ada'), [])
})
