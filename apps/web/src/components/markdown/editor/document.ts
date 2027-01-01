/** Between Markdown, which is what is saved, and the document that the editor works on. */
import type { JSONContent } from '@tiptap/core'
import type { BlockContent, Html, ListItem, Nodes, PhrasingContent, Root, RootContent, Table, TableRow, Text } from 'mdast'
import type { Info, State } from 'mdast-util-to-markdown'
import remarkGfm from 'remark-gfm'
import remarkParse from 'remark-parse'
import remarkStringify, { type Options } from 'remark-stringify'
import { unified } from 'unified'

type Mark = NonNullable<JSONContent['marks']>[number]

const parser = unified().use(remarkParse).use(remarkGfm).freeze()

/** What the editor has no way to show, such as HTML and footnotes, stays Markdown. */
const asWritten = (type: 'rawBlock' | 'rawInline', node: RootContent): JSONContent => ({
  type,
  attrs: { text: node.type === 'html' ? node.value : writer.stringify({ type: 'root', children: [node] }).trimEnd() },
})

const text = (value: string, marks: Mark[]): JSONContent[] =>
  value
    .split('\n')
    .flatMap((line, index) => [...(index > 0 ? [{ type: 'hardBreak' }] : []), ...(line ? [{ type: 'text', text: line, marks }] : [])])

function readInline(nodes: PhrasingContent[], marks: Mark[] = []): JSONContent[] {
  return nodes.flatMap((node): JSONContent[] => {
    const within = (mark: Mark) => readInline((node as { children: PhrasingContent[] }).children, [...marks, mark])
    switch (node.type) {
      case 'text':
        return text(node.value, marks)
      case 'inlineCode':
        return node.value ? [{ type: 'text', text: node.value.replace(/\n/g, ' '), marks: [...marks, { type: 'code' }] }] : []
      case 'break':
        return [{ type: 'hardBreak' }]
      case 'strong':
        return within({ type: 'bold' })
      case 'emphasis':
        return within({ type: 'italic' })
      case 'delete':
        return within({ type: 'strike' })
      case 'link':
        return within({ type: 'link', attrs: { href: node.url, title: node.title ?? null } })
      case 'image':
        return [{ type: 'image', attrs: { src: node.url, alt: node.alt ?? '', title: node.title ?? null }, marks }]
      default:
        return [{ ...asWritten('rawInline', node), marks }]
    }
  })
}

const paragraph = (content: JSONContent[]): JSONContent => ({ type: 'paragraph', content })

/** Lists with and without checkboxes are different things in the editor, so one that mixes them is split. */
function readList(items: ListItem[], start: number | null): JSONContent[] {
  const lists: JSONContent[] = []
  for (const [index, item] of items.entries()) {
    const isTask = typeof item.checked === 'boolean'
    const type = isTask ? 'taskList' : start === null ? 'bulletList' : 'orderedList'
    const blocks = readBlocks(item.children)
    const content = blocks[0]?.type === 'paragraph' ? blocks : [paragraph([]), ...blocks]
    if (lists.at(-1)?.type !== type) lists.push({ type, content: [], ...(start !== null && { attrs: { start: start + index } }) })
    lists.at(-1)!.content!.push(isTask ? { type: 'taskItem', attrs: { checked: item.checked }, content } : { type: 'listItem', content })
  }
  return lists
}

function readTable({ align = [], children }: Table): JSONContent {
  const width = Math.max(...children.map((row) => row.children.length))
  return {
    type: 'table',
    content: children.map((row, index) => ({
      type: 'tableRow',
      content: Array.from({ length: width }, (_, column) => ({
        type: index === 0 ? 'tableHeader' : 'tableCell',
        attrs: { align: align?.[column] ?? null },
        content: [paragraph(readInline(row.children[column]?.children ?? []))],
      })),
    })),
  }
}

function readBlocks(nodes: RootContent[]): JSONContent[] {
  return nodes.flatMap((node): JSONContent[] => {
    switch (node.type) {
      case 'paragraph':
        return [paragraph(readInline(node.children))]
      case 'heading':
        return [{ type: 'heading', attrs: { level: node.depth }, content: readInline(node.children) }]
      case 'blockquote': {
        const content = readBlocks(node.children)
        return [{ type: 'blockquote', content: content.length > 0 ? content : [paragraph([])] }]
      }
      case 'list':
        return readList(node.children, node.ordered ? (node.start ?? 1) : null)
      case 'code': {
        const language = [node.lang, node.meta].filter(Boolean).join(' ') || null
        return [{ type: 'codeBlock', attrs: { language }, content: node.value ? [{ type: 'text', text: node.value }] : [] }]
      }
      case 'thematicBreak':
        return [{ type: 'horizontalRule' }]
      case 'table':
        return [readTable(node)]
      default:
        return [asWritten('rawBlock', node)]
    }
  })
}

export function readMarkdown(markdown: string): JSONContent {
  const source = markdown.replace(/\r\n?/g, '\n')
  const content = readBlocks(parser.parse(source).children)
  return { type: 'doc', content: content.length > 0 ? content : [paragraph([])] }
}

// ---------------------------------------------------------------------------

const isSame = (a: Mark, b: Mark) => a.type === b.type && (a.type !== 'link' || (a.attrs?.href === b.attrs?.href && a.attrs?.title === b.attrs?.title))

/** What stands for a node by itself, without the marks that go around it. */
function writeLeaf({ type, text = '', attrs, marks }: JSONContent): PhrasingContent[] {
  if (type === 'hardBreak') return [{ type: 'break' }]
  if (type === 'rawInline') return [verbatim(attrs!.text)]
  if (type === 'image') return attrs!.src ? [{ type: 'image', url: attrs!.src, alt: attrs!.alt, title: attrs!.title }] : []
  return [isCode({ marks }) ? { type: 'inlineCode', value: text } : { type: 'text', value: text }]
}

/** Markdown that goes out as it is. Only HTML is called that, as the space before it matters more than for other text. */
const verbatim = (value: string) => ({ type: value.startsWith('<') ? 'html' : 'verbatim', value }) as Html

const isCode = ({ marks }: JSONContent) => Boolean(marks?.some((mark) => mark.type === 'code'))
const isPlain = (node: JSONContent) => node.type === 'text' && !isCode(node)

/** Without what Markdown has no way to say: spaces at either end of a line, and code that touches other code. */
function tidy(nodes: JSONContent[] = []) {
  const tidied: JSONContent[] = []
  const around = ({ marks = [] }: JSONContent) => marks.filter((mark) => mark.type !== 'code')
  const hasSame = (a: JSONContent, b: JSONContent) => around(a).length === around(b).length && around(a).every((mark) => around(b).some((other) => isSame(mark, other)))
  for (const [index, node] of nodes.entries()) {
    const last = tidied.at(-1)
    let { text } = node
    if (isPlain(node)) {
      if (!last || last.type === 'hardBreak') text = text!.replace(/^[ \t]+/, '')
      if (!nodes[index + 1] || nodes[index + 1].type === 'hardBreak') text = text!.replace(/[ \t]+$/, '')
    }
    if (last && isCode(last) && isCode(node) && hasSame(last, node)) tidied[tidied.length - 1] = { ...last, text: last.text! + text }
    else if (node.type !== 'text' || text) tidied.push(node.type === 'text' ? { ...node, text } : node)
  }
  return tidied
}

/** For headings and cells, which are a single line. */
const oneLine = (nodes: JSONContent[] = []) => tidy(nodes.map((node) => (node.type === 'hardBreak' ? { type: 'text', text: ' ' } : node)))

const WRAPS = { bold: 'strong', italic: 'emphasis', strike: 'delete' } as const

/** Marks lie side by side in the editor. In Markdown they go around each other: the one that goes on the longest is outermost. */
function writeInline(nodes: JSONContent[], done: Mark[] = []): PhrasingContent[] {
  const written: PhrasingContent[] = []
  let index = 0
  while (index < nodes.length) {
    const open = (nodes[index].marks ?? []).filter((mark) => mark.type !== 'code' && !done.some((one) => isSame(one, mark)))
    const reach = (mark: Mark) => {
      let end = index
      while (nodes[end]?.type === 'hardBreak' || nodes[end]?.marks?.some((one) => isSame(one, mark))) end++
      while (nodes[end - 1].type === 'hardBreak') end--
      return end
    }
    const [longest] = open.map((mark) => ({ mark, end: reach(mark) })).sort((a, b) => b.end - a.end)
    if (!longest) {
      written.push(...writeLeaf(nodes[index++]))
      continue
    }
    const { mark, end } = longest
    let inside = nodes.slice(index, end)
    const start = index
    index = end
    if (mark.type === 'link') {
      written.push({ type: 'link', url: mark.attrs!.href, title: mark.attrs!.title, children: writeInline(inside, [...done, mark]) as [] })
      continue
    }
    // Next to a space, stars are only stars. So they are between a letter and a bracket or the like.
    const isWord = (char: string | undefined) => char !== undefined && /[\p{L}\p{N}_]/u.test(char)
    const leading = isWord(nodes[start - 1]?.text?.at(-1)) ? /^[\s\p{P}\p{S}]+/u : /^\s+/
    const trailing = isWord(nodes[end]?.text?.[0]) ? /[\s\p{P}\p{S}]+$/u : /\s+$/
    let before = ''
    let after = ''
    while (inside.length > 0 && isPlain(inside[0]) && leading.test(inside[0].text!)) {
      const [space] = leading.exec(inside[0].text!)!
      before += space
      inside = [{ ...inside[0], text: inside[0].text!.slice(space.length) }, ...inside.slice(1)].filter((node) => node.text !== '')
    }
    while (inside.length > 0 && isPlain(inside.at(-1)!) && trailing.test(inside.at(-1)!.text!)) {
      const last = inside.at(-1)!
      const trimmed = last.text!.replace(trailing, '')
      after = last.text!.slice(trimmed.length) + after
      inside = [...inside.slice(0, -1), { ...last, text: trimmed }].filter((node) => node.text !== '')
    }
    if (before) written.push({ type: 'text', value: before })
    if (inside.length > 0) written.push({ type: WRAPS[mark.type as keyof typeof WRAPS], children: writeInline(inside, [...done, mark]) })
    if (after) written.push({ type: 'text', value: after })
  }
  return written
}

/** An empty line ends a paragraph, so two line breaks in a row do too. */
function writeParagraphs(nodes: JSONContent[] = []): BlockContent[] {
  const parts: JSONContent[][] = [[]]
  for (const [index, node] of nodes.entries()) {
    if (node.type !== 'hardBreak') parts.at(-1)!.push(node)
    else if (nodes[index + 1]?.type === 'hardBreak') parts.push([])
    else if (parts.at(-1)!.length > 0) parts.at(-1)!.push(node)
  }
  return parts.flatMap((part) => {
    while (part.at(-1)?.type === 'hardBreak') part.pop()
    const children = writeInline(tidy(part))
    return children.length > 0 ? [{ type: 'paragraph' as const, children }] : []
  })
}

const writeItems = (list: JSONContent): ListItem[] =>
  (list.content ?? []).flatMap((item) => {
    const children = writeBlocks(item.content) as BlockContent[]
    // Without any text, a checkbox would come back as brackets.
    if (item.type === 'taskItem' && children[0]?.type !== 'paragraph') return children.length > 0 ? [{ type: 'listItem', spread: false, children }] : []
    return [{ type: 'listItem', spread: false, checked: item.type === 'taskItem' ? Boolean(item.attrs?.checked) : null, children }]
  })

function writeTable({ content = [] }: JSONContent): Table {
  // Whatever goes beyond the head is not shown.
  const width = Math.max(...content.map((row) => row.content?.length ?? 0))
  return {
    type: 'table',
    align: content[0]?.content?.map((cell) => cell.attrs?.align ?? null),
    children: content.map((row): TableRow => ({
      type: 'tableRow',
      children: Array.from({ length: width }, (_, column) => {
        const lines = (row.content?.[column]?.content ?? []).flatMap((line, index) => [...(index > 0 ? [{ type: 'text', text: ' ' }] : []), ...(line.content ?? [])])
        return { type: 'tableCell', children: writeInline(oneLine(lines)) }
      }),
    })),
  }
}

function writeBlocks(nodes: JSONContent[] = []): RootContent[] {
  return nodes.flatMap((node): RootContent[] => {
    switch (node.type) {
      case 'heading': {
        const children = writeInline(oneLine(node.content))
        return children.length > 0 ? [{ type: 'heading', depth: node.attrs!.level, children }] : []
      }
      case 'blockquote':
        return [{ type: 'blockquote', children: writeBlocks(node.content) as BlockContent[] }]
      case 'bulletList':
      case 'taskList':
      case 'orderedList': {
        const children = writeItems(node)
        const isOrdered = node.type === 'orderedList' || typeof node.attrs?.start === 'number'
        return children.length > 0 ? [{ type: 'list', ordered: isOrdered, start: isOrdered ? node.attrs?.start : null, spread: false, children }] : []
      }
      case 'codeBlock': {
        const [, lang, meta] = /^(\S*)\s*([^]*)$/.exec(node.attrs?.language ?? '')!
        return [{ type: 'code', lang: lang || null, meta: meta || null, value: node.content?.[0]?.text ?? '' }]
      }
      case 'horizontalRule':
        return [{ type: 'thematicBreak' }]
      case 'table':
        return [writeTable(node)]
      case 'rawBlock':
        return [verbatim(node.attrs!.text)]
      default:
        return writeParagraphs(node.content)
    }
  })
}

/** Whether an address is recognised as a link by itself, up to its last character. */
const isBare = (label: string, url: string) =>
  (url === label && /^https?:\/\/[^\s<>\]()`|\\]*[^\s<>[\]()`|\\?!.,:;'"*_~]$/i.test(label)) ||
  (url === `http://${label}` && /^www\.[a-z0-9.-]*[a-z0-9]$/i.test(label)) ||
  (url === `mailto:${label}` && /^[\w.+-]+@[a-z0-9-]+(\.[a-z0-9-]*[a-z0-9])+$/i.test(label))

/**
 * Whether a block of a list item needs no empty line before it. Without one, much of what follows a line of text goes on
 * with it instead: a rule makes it a heading, and a list that starts at 3 becomes part of it.
 */
function canFollow(left: Nodes, right: Nodes) {
  if (['heading', 'code', 'thematicBreak'].includes(left.type)) return true
  if (left.type !== 'paragraph') return false
  if (right.type === 'list') return (!right.ordered || (right.start ?? 1) === 1) && right.children[0].children.length > 0
  return ['heading', 'code'].includes(right.type)
}

const writer = unified()
  .use(remarkGfm, { tablePipeAlign: false })
  .use(remarkStringify, {
    bullet: '-',
    rule: '-',
    listItemIndent: 'one',
    resourceLink: true,
    join: [(left, right, parent) => (parent.type === 'listItem' && !canFollow(left, right) ? 1 : undefined)],
    handlers: {
      verbatim: ({ value }: Html) => value,
      // Sprout shows a line break wherever there is one.
      break: () => '\n',
      // Without what is only there to be careful: people and agents read this too, and it hides who is mentioned.
      text: (node: Text, _parent: unknown, state: State, info: Info) =>
        state
          .safe(node.value, info)
          .replace(/(?<=[\p{L}\p{N}])(?:\\_)+(?=[\p{L}\p{N}])|@[a-z0-9](?:[a-z0-9._-]|\\_)*(?!&)/giu, (part) => part.replace(/\\/g, ''))
          .replace(/(?<=[\w.+-])\\@/g, '@')
          // With anything else in it, an address would come back as another one.
          .replace(/(?:https?\\:\/\/|www\\\.)(?:[^\s<>[\]()`|\\]|\\[:._*~@])+(?=\s|$)/gi, (address) => (state.stack.includes('label') ? address : address.replace(/\\/g, ''))),
    } as Options['handlers'],
  })
  .freeze()

/** Addresses that are shown as they are need no brackets. Whatever is next to one must not become part of it. */
function unwrapLinks(node: Nodes) {
  if (!('children' in node)) return
  const children = node.children as Nodes[]
  for (const [index, child] of children.entries()) {
    unwrapLinks(child)
    if (child.type !== 'link' || child.title || child.children.length !== 1) continue
    const [label] = child.children
    const before = children[index - 1]
    const after = children[index + 1]
    const isFree =
      (!before || before.type === 'break' || (before.type === 'text' && /[\s(]$/.test(before.value))) &&
      (!after || after.type === 'break' || (after.type === 'text' && /^[?!.,:)\]]*(?:\s|$)/.test(after.value)))
    if (label.type === 'text' && isFree && !Object.values<string>(WRAPS).includes(node.type) && isBare(label.value, child.url)) children[index] = verbatim(label.value)
  }
}

export function writeMarkdown(document: JSONContent): string {
  const root: Root = { type: 'root', children: writeBlocks(document.content) }
  unwrapLinks(root)
  return writer.stringify(root).trimEnd()
}
