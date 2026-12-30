/** Text by people and agents: what is rendered of it, what is not, and how it reads on one line. */
import assert from 'node:assert/strict'
import { fileURLToPath } from 'node:url'
import { after, test } from 'node:test'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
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
const { Markdown } = await vite.ssrLoadModule('/src/components/markdown/markdown.tsx')
const { plainText } = await vite.ssrLoadModule('/src/lib/plain-text.ts')
const render = (children: string, props = {}) => renderToStaticMarkup(createElement(Markdown, props, children))

test('works without a base address', () => {
  assert.match(render('**bold** and [a](https://example.com/x)'), /<strong>bold<\/strong> and <a href="https:\/\/example\.com\/x" target="_blank" rel="noopener noreferrer nofollow">a<\/a>/)
  assert.match(render('[a](/account)'), /<span>a<\/span>/)
  assert.match(render('[a](/x)', { base: 'https://example.com/y' }), /href="https:\/\/example\.com\/x"/)
})

test('leaves out HTML, unsafe links and remote pictures', () => {
  const html = render('<img src="https://e.example/a.png"><script>alert(1)</script>\n\n[a](javascript:alert(1)) [b](data:text/html,x)\n\n![pic](https://e.example/p.png)')
  assert.doesNotMatch(html, /<img|<script|javascript:|data:/)
  assert.match(html, /<a href="https:\/\/e\.example\/p\.png"[^>]*>Image: pic<\/a>/)
})

test('has no links at all where nobody answers for the text', () => {
  const html = render('[a](https://e.example/x) https://e.example/y ![pic](https://e.example/p.png) <a href="https://e.example/z">z</a>', { links: false })
  assert.doesNotMatch(html, /<a|href|<img/)
  assert.match(html, /<span>a<\/span>.*https:\/\/e\.example\/y.*Image: pic/)
})

test('linked images keep only the enclosing link, even through emphasis', () => {
  for (const image of ['![badge](badge.svg)', '*![badge](badge.svg)*']) {
    const html = render('[' + image + '](status)', { base: 'https://example.com/' })
    assert.equal(html.match(/<a /g)?.length, 1)
    assert.match(html, /href="https:\/\/example\.com\/status"[^>]*>.*Image: badge.*<\/a>/)
    assert.doesNotMatch(html, /badge\.svg|<img/)
  }
})

test('the table guard and parser agree on line endings', () => {
  const rows = ['|a'.repeat(100), '|-'.repeat(100), ...Array(205).fill('|x')]
  for (const newline of ['\r\n', '\r']) {
    assert.match(render(rows.join(newline)), /asWritten/)
    assert.equal(render('one' + newline + 'two', { breaks: true }), render('one\ntwo', { breaks: true }))
  }
})

test('keeps single line breaks only where asked to', () => {
  assert.doesNotMatch(render('one\ntwo'), /<br/)
  assert.match(render('one\n*two\nthree*', { breaks: true }), /one<br\/>\s*<em>two<br\/>\s*three<\/em>/)
  assert.doesNotMatch(render('```\none\ntwo\n```', { breaks: true }), /<br/)
  assert.equal(render('one  \ntwo', { breaks: true }).match(/<br/g)?.length, 1)
})

test('text made to hang or crash the page is shown as written', () => {
  const columns = 4000
  const attacks = {
    quotes: `${'>'.repeat(19_000)}x`,
    lists: `${'- '.repeat(9_000)}x`,
    stars: `${'*'.repeat(9_000)}a${'*'.repeat(9_000)}`,
    table: `${'|a'.repeat(columns)}\n${'|-'.repeat(columns)}\n${'|\n'.repeat(1500)}`,
  }
  for (const [name, text] of Object.entries(attacks)) {
    const from = performance.now()
    assert.match(render(text), /asWritten/, name)
    assert.ok(performance.now() - from < 1000, name)
  }
  assert.doesNotMatch(render('> > - deep\n\n**********\n\n| a | b |\n|---|---|\n| 1 | 2 |'), /asWritten/)
})

test('a snippet has the words without the symbols', () => {
  const cases: [string, string][] = [
    ['# Title\n\nSome **bold**, *slanted*, ~~gone~~ and ***both***', 'Title Some bold, slanted, gone and both'],
    ['- [x] done\n- [ ] not\n* more\n1. first', 'done not more 1. first'],
    ['> > quoted\n> text\n\n---\nend', 'quoted text end'],
    ['[a link](https://e.example/a_(b)) and ![a picture](x.png) and <https://e.example/_x_>', 'a link and a picture and https://e.example/_x_'],
    ['[![badge](a.svg)](https://e.example)', 'badge'],
    ['Run `git **x** a_b_c`\n```sh\n# not a heading\n```', 'Run git **x** a_b_c # not a heading'],
    ['| a | b |\n|---|:-:|\n| 1 | 2 |', 'a b 1 2'],
    ['snake_case_name, __init__ and 2 * 3 * 4 < 5', 'snake_case_name, init and 2 * 3 * 4 < 5'],
    ['\\*as typed\\* https://e.example/a_b_c <b>x</b><!-- y -->', '*as typed* https://e.example/a_b_c x'],
    ['Heading\n=====\n**a *b* c**', 'Heading a b c'],
    ['  \n---', ''],
  ]
  for (const [markdown, words] of cases) assert.equal(plainText(markdown), words)
})

test('a snippet of anything takes no time', () => {
  for (const part of ['*', '_', '`', '[', '![', '<', '- ', '> ', '|', '~', ' ', '\\', '[a](', '<!--', '*a ', '_a ']) {
    const from = performance.now()
    plainText(part.repeat(30_000))
    plainText(`${part.repeat(900 / part.length)}x`)
    assert.ok(performance.now() - from < 200, part)
  }
})

test('marks mentions of members, and nothing else', () => {
  const members = [{ name: 'Ada Lovelace', username: 'ada' }, { name: 'Ben', username: 'ben.k' }, { name: 'Ada Two', username: 'ada_' }]
  const marked = (text: string, props = {}) => Array.from(render(text, { members, ...props }).matchAll(/<span class="[^"]*mention[^"]*" title="([^"]*)">(.*?)<\/span>/g), ([, title, shown]) => [title, shown])
  assert.deepEqual(marked('Hi **@ada**, _@Ada_ and (@ben.k).\n@ada.', { breaks: true }), [['Ada Lovelace', '@ada'], ['Ada Lovelace', '@Ada'], ['Ben', '@ben.k'], ['Ada Lovelace', '@ada']])
  assert.deepEqual(marked('@ada_. and @ada...'), [['Ada Two', '@ada_'], ['Ada Lovelace', '@ada']])
  assert.match(render('Ask @ada.', { members }), /<\/span>\.<\/p>/)
  for (const text of ['`@ada`', '```\n@ada\n```', 'x@ada.com', 'x@ada', '@ada/types', '@ada@example.com', 'https://example.com/@ada', '@ada-x', '@ben', '@cat']) assert.deepEqual(marked(text), [], text)
  assert.deepEqual(marked('@ada', { members: undefined }), [])
})
