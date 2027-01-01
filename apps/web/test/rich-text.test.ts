/** What the editor makes of Markdown, and that it gives the same back. */
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { readMarkdown, writeMarkdown } from '../src/components/markdown/editor/document.ts'

const again = (markdown: string) => writeMarkdown(readMarkdown(markdown))

test('text that is opened and saved stays as it is', () => {
  const texts = [
    '',
    'one\ntwo\n\nthree',
    'one\nhttps://example.com/one\nhttps://example.com/two\n[^1] and\n[text][ref]\n\n[^1]: note\n\n[ref]: https://example.com',
    '# Title\n\n## Next\n\ntext',
    '**bold** and *slanted*, ~~gone~~, `code` and ***both***',
    '**bold with *slanted* in it** and *slanted* **bold**',
    '[a link](https://example.com/x "title") and [`file.ts`](https://example.com/y)',
    'See https://example.com/a_b?c=d#e and mail someone@example.com about www.example.com.\n(https://example.com/x)',
    '- one\n- two\n  - deeper\n    1. deepest\n- three',
    '3. three\n4. four',
    '- [ ] open\n- [x] done\n  - [ ] inside',
    '1. [ ] first\n2. [x] second\n   1. [ ] inside',
    '4. [ ] four\n5. [ ] five',
    '> quoted\n>\n> - list\n> - in it',
    '```ts title="a.ts"\nconst a = `**b**`\n\n\nend\n```',
    '| a | b | c |\n| :- | :-: | -: |\n| 1 | **2** | `x \\| y` |',
    'before\n\n---\n\nafter',
    '![shot.png](/api/issues/1/attachments/2#10x20)',
    'text ![badge](https://example.com/b.svg) text',
    '<details>\n<summary>More</summary>\n\nhidden\n\n</details>',
    'a <kbd>K</kbd> b<!-- note -->',
    'a note[^1] and [a reference][ref]\n\n[^1]: The note.\n\n[ref]: https://example.com',
    '@some_one_ and @other.person-x: snake_case_name',
    '> <details>\n> <summary>x</summary>\n> </details>\n\nend',
    '- a\n\n  <div>\n  hello\n  </div>',
    '> a[^1]\n>\n> [^1]: one\n>     two',
    'See https://github.com/o/r/tree/main/[slug] and more.',
    '[https://example.com/\\[a\\]\\*b\\*](https://example.com/x)',
    '**a <kbd>K</kbd> b**',
    '1. one\n   ```\n   code\n   ```\n2. two',
  ]
  for (const text of texts) {
    const once = again(text)
    assert.equal(once, text)
    assert.deepEqual(readMarkdown(once), readMarkdown(text))
  }
})

const doc = (...content: object[]) => ({ type: 'doc', content })
const p = (...content: object[]) => ({ type: 'paragraph', content })
const t = (text: string, ...marks: string[]) => ({ type: 'text', text, marks: marks.map((type) => ({ type })) })

test('what is in a list item stays what it is', () => {
  for (const text of [
    '- a\n\n  ---',
    '- [x] a\n\n  ---\n- [ ] b',
    '- a\n\n  3. x\n  4. y',
    '- a [b][ref]\n\n  [ref]: https://example.com',
    '- a\n\n  <div>\n  x\n  </div>\n\n  b',
    '- a\n\n  > quoted\n\n  b',
    '- a\n\n  > 3. x',
    '- a\n  - inside\n\n  b',
    '- a\n\n  | b |\n  | - |\n  | c |\n\n  d',
    '- a\n\n  -',
    '- a\n  1. b\n     - c\n\n  # d\n  e',
  ]) {
    assert.equal(again(text), text)
    assert.deepEqual(readMarkdown(again(text)), readMarkdown(text))
  }
})

test('what was typed never turns into something else', () => {
  for (const text of ['# no title', '- no list', '1. no list', '> no quote', '*no stars*', '_no_ __no__', '`no code`', '[no](link)', '<b>no</b>', '~no~', '---', '[ ] no', '&amp;', 'a\\_b', '```', '+ x', '![x](y)', '__init__', 'a_b_c'])
    assert.deepEqual(readMarkdown(writeMarkdown(doc(p(t(text))))).content, [p(t(text))], text)
})

test('marks give way to the spaces around words', () => {
  assert.equal(writeMarkdown(doc(p(t('a '), t(' bold ', 'bold'), t('b')))), 'a  **bold** b')
  assert.equal(writeMarkdown(doc(p(t('one ', 'bold'), t('two', 'bold', 'italic'), t(' three', 'bold')))), '**one *two* three**')
  assert.equal(writeMarkdown(doc(p(t('a'), t('  ', 'bold'), t('b')))), 'a  b')
  assert.equal(writeMarkdown(doc(p(t('@alex'), t('(lead)', 'bold')))), '@alex(**lead)**')
  assert.equal(writeMarkdown(doc(p(t('Note:', 'bold'), t('text')))), '**Note**:text')
})

test('a table is as wide as its widest row', () => {
  const cell = (...lines: string[]) => ({ type: 'tableCell', content: lines.map((line) => p(...(line ? [t(line)] : []))) })
  const row = (...content: object[]) => ({ type: 'tableRow', content })
  assert.equal(writeMarkdown(doc({ type: 'table', content: [row(cell('a')), row(cell('1', '2'), cell(''), cell('3'))] })), '| a | | |\n| - | - | - |\n| 1 2 | | 3 |')
})

test('a heading is one line, and code only joins code of the same kind', () => {
  const heading = (...content: object[]) => doc({ type: 'heading', attrs: { level: 1 }, content })
  const br = { type: 'hardBreak' }
  assert.equal(writeMarkdown(heading(t('a'), br, br, t('b'), br)), '# a  b')
  assert.equal(writeMarkdown(heading(br)), '')
  assert.equal(writeMarkdown(doc(p(t('foo', 'code'), t('bar', 'bold', 'code')))), '`foo`**`bar`**')
})

test('what is empty is left out', () => {
  assert.equal(writeMarkdown(doc(p(), p(t('a')), p(), p(t('b'), { type: 'hardBreak' }))), 'a\n\nb')
  assert.equal(writeMarkdown(doc(p(t('a'), { type: 'hardBreak' }, { type: 'hardBreak' }, t('b')))), 'a\n\nb')
  assert.equal(writeMarkdown(doc({ type: 'taskList', content: [{ type: 'taskItem', attrs: { checked: false }, content: [p()] }] })), '')
  assert.equal(writeMarkdown(doc(p({ type: 'image', attrs: { src: null, alt: 'still uploading' } }))), '')
})
