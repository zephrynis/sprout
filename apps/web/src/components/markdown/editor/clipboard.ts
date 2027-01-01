import type { JSONContent } from '@tiptap/core'
import { closeHistory } from '@tiptap/pm/history'
import { Fragment, type Node, type Schema, Slice } from '@tiptap/pm/model'
import { TextSelection } from '@tiptap/pm/state'
import type { EditorProps, EditorView } from '@tiptap/pm/view'
import { readFileAddress } from '../addresses'
import { isHostile } from '../is-hostile'
import { readMarkdown, writeMarkdown } from './document'
import { withAddresses } from './uploads'

/** Only paragraphs go on in the line that has the cursor. Anything else, such as a list, starts after it. */
function openParagraphs({ content }: Slice) {
  const isOpen = (node: Node | null) => Number(node?.type.name === 'paragraph')
  return new Slice(content, isOpen(content.firstChild), isOpen(content.lastChild))
}

/** Pasted text as what its Markdown says. Null if it says nothing more than the words. */
function readPasted(text: string, schema: Schema): Slice | null {
  if (isHostile(text)) return null
  const content = readMarkdown(text).content!
  if (content.length === 1 && content[0].type === 'paragraph') {
    const words = (value: string) => (value ? [{ type: 'text', text: value }] : [])
    content[0].content = [
      ...words(/^[ \t]*/.exec(text)![0]),
      // Without a block of its own it is more likely a type, as in `Promise<void>`, which readers would not see.
      ...content[0].content!.map((node) => (node.type === 'rawInline' && node.attrs!.text.startsWith('<') ? { type: 'text', text: node.attrs!.text, marks: node.marks } : node)),
      ...words(/[ \t]*$/.exec(text)![0]),
    ]
  }
  const isOnlyWords = content.length === 1 && content[0].type === 'paragraph' && content[0].content!.every((node) => node.type === 'text' && !node.marks?.length)
  if (isOnlyWords && content[0].content!.map((node) => node.text).join('') === text) return null
  return openParagraphs(new Slice(schema.nodeFromJSON({ type: 'doc', content }).content, 0, 0))
}

/** Cells hold nothing but lines of text and are never merged. Anything else would break up the table. */
function flattenTable(table: HTMLTableElement) {
  for (const block of table.querySelectorAll('ul, ol, li, pre, blockquote, h1, h2, h3, h4, h5, h6, hr')) {
    const line = document.createElement('div')
    line.append(...block.childNodes)
    block.replaceWith(line)
  }
  const rows = [...table.rows]
  for (const cell of rows.flatMap((row) => [...row.cells])) {
    for (let more = Math.min(cell.colSpan, 50); more > 1; more--) {
      const added = document.createElement(cell.tagName) as HTMLTableCellElement
      added.rowSpan = cell.rowSpan
      cell.after(added)
    }
    cell.colSpan = 1
  }
  for (const [index, row] of rows.entries()) {
    for (const cell of row.cells) {
      for (const below of rows.slice(index + 1, index + cell.rowSpan)) below.insertBefore(document.createElement('td'), below.cells[cell.cellIndex] ?? null)
      cell.rowSpan = 1
    }
  }
}

function tidyHtml(pasted: string) {
  // Browsers copy the full address of a link.
  const html = pasted.replaceAll(/href="([^"]+)"/g, (link, address: string) => {
    const path = address.replace(window.location.origin, '')
    return readFileAddress(path) ? `href="${path}"` : link
  })
  if (!/<t[dh]|data-level|<pre/i.test(html)) return html
  const { body } = new DOMParser().parseFromString(html, 'text/html')
  for (const table of body.querySelectorAll('table')) flattenTable(table)
  // Text that Sprout only shows has other headings, and the last line of code there has an end.
  for (const heading of body.querySelectorAll<HTMLElement>('h3[data-level="1"], h4[data-level="2"], h5[data-level="3"]')) {
    const real = document.createElement(`h${heading.dataset.level}`)
    real.append(...heading.childNodes)
    heading.replaceWith(real)
  }
  for (const code of body.querySelectorAll('pre > code')) if (code.lastChild) code.lastChild.textContent = code.lastChild.textContent!.replace(/\n$/, '')
  return body.innerHTML
}

/** Goes in as it is first and as Markdown then, so that undo leaves the text itself. */
function pasteMarkdown(view: EditorView, text: string, markdown: Slice) {
  const { schema, tr, selection } = view.state
  const { from, $from } = selection
  // Into an empty item of the same kind of list go the items, rather than another list.
  const isInItem = $from.depth > 2 && $from.parent.content.size === 0 && markdown.content.childCount === 1 && markdown.content.firstChild!.type === $from.node(-2).type
  const slice = isInItem ? Slice.maxOpen(markdown.content) : markdown
  // Such as several cells, which it cannot be told of what has become.
  if (!(selection instanceof TextSelection)) return view.dispatch(tr.replaceSelection(slice).setMeta('paste', true).scrollIntoView())
  const lines = text.split(/(?:\r\n?|\n)+/).map((line) => schema.nodes.paragraph.create(null, line ? schema.text(line) : null))
  view.dispatch(closeHistory(tr.replaceSelection(new Slice(Fragment.from(lines), 1, 1))))
  const next = view.state.tr
  next.setSelection(TextSelection.between(next.doc.resolve(from), view.state.selection.$to))
  view.dispatch(closeHistory(next.replaceSelection(slice)).setMeta('paste', true).scrollIntoView())
}

/** What VS Code copies is code in its own colours. True if it was taken here: only several lines of code become a block. */
export function pasteFromCode(view: EditorView, clipboard: DataTransfer) {
  const data = clipboard.getData('vscode-editor-data')
  const text = clipboard.getData('text/plain')
  const { tr, schema, selection } = view.state
  if (!data || !text || selection.$from.parent.type.spec.code) return false
  if (!text.trimEnd().includes('\n')) {
    view.dispatch(tr.insertText(text.trimEnd()).scrollIntoView())
    return true
  }
  const slice = data.includes('"mode":"markdown"') && readPasted(text, schema)
  if (!slice) return false
  pasteMarkdown(view, text, slice)
  return true
}

export function clipboardProps() {
  let markdown: string | null = null
  let pasted: { text: string; slice: Slice } | null = null
  return {
    clipboardTextParser(text, _context, isPlain, { state: { schema } }) {
      const slice = isPlain ? null : readPasted(text, schema)
      markdown = slice && text
      // Without one, ProseMirror goes on by itself.
      return slice as Slice
    },
    // By now it has been opened as far as it goes.
    transformPasted(slice) {
      if (markdown === null) return slice
      pasted = { text: markdown, slice: openParagraphs(slice) }
      markdown = null
      return pasted.slice
    },
    /** True if it was Markdown that was pasted, which this has done then. */
    paste(view, slice) {
      if (pasted?.slice !== slice) return false
      pasteMarkdown(view, pasted.text, slice)
      return true
    },
    transformPastedHTML: tidyHtml,
    clipboardTextSerializer: writeCopied,
  } satisfies EditorProps & { paste: (view: EditorView, slice: Slice) => boolean }
}

/** What is copied is Markdown wherever only text can be pasted, unless it is just some words of a line. */
function writeCopied(slice: Slice): string {
  const { content } = slice
  let within = content
  let depth = 0
  while (within.childCount === 1 && !within.firstChild!.isInline) {
    const { isTextblock, content: inner } = within.firstChild!
    depth++
    if (isTextblock && Math.min(slice.openStart, slice.openEnd) >= depth) return inner.textBetween(0, inner.size, '\n', '\n')
    within = inner
  }
  const nodes = content.toJSON() as JSONContent[]
  // A picture or some rows can be copied without what they are in.
  const parent = content.firstChild?.isInline ? 'paragraph' : content.firstChild?.type.name === 'tableRow' ? 'table' : null
  const document = { type: 'doc', content: parent ? [{ type: parent, content: nodes }] : nodes }
  return writeMarkdown(withAddresses(document))
}
