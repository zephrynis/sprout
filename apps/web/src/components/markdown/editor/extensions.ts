import { Extension, type Extensions, InputRule, Node, mergeAttributes } from '@tiptap/core'
import { Code } from '@tiptap/extension-code'
import { TaskItem, TaskList } from '@tiptap/extension-list'
import { TableCell, TableHeader, TableKit } from '@tiptap/extension-table'
import { Placeholder } from '@tiptap/extensions'
import type { MarkType, Node as DocumentNode } from '@tiptap/pm/model'
import { NodeSelection, Plugin, PluginKey, TextSelection } from '@tiptap/pm/state'
import { Decoration, DecorationSet } from '@tiptap/pm/view'
import { ReactNodeViewRenderer } from '@tiptap/react'
import StarterKit from '@tiptap/starter-kit'
import type { Member } from '@/lib/api/client'
import { readFileAddress, safeAddress } from '../addresses'
import styles from '../markdown.module.css'
import { MENTION, namesOf, readMention } from '../mentions'
import { ImageView } from './image-view'
import { addressOf, uploads } from './uploads'

export const isAllowedLink = (address: string) => safeAddress(address) !== null || readFileAddress(address) !== null

const Picture = Node.create({
  name: 'image',
  group: 'inline',
  inline: true,
  atom: true,
  draggable: true,
  addAttributes: () => ({ src: { default: '', rendered: false }, alt: { default: '', rendered: false }, title: { default: null, rendered: false } }),
  // Other pages come with pictures that are written out in their address, which would not fit in a text.
  parseHTML: () => [
    { tag: 'img[src]', getAttrs: (element) => isAllowedLink(element.getAttribute('src')!) && null },
    // From an editor, or from a text on the page, where it is within a link to itself.
    ...['[data-picture]', 'a:has(> [data-picture])'].map((tag) => ({
      tag,
      priority: 100,
      getAttrs(element: HTMLElement) {
        const { picture = '', alt = '', title = null } = (element.matches('[data-picture]') ? element : element.querySelector<HTMLElement>('[data-picture]')!).dataset
        return (isAllowedLink(picture) || uploads.get().has(picture)) && { src: picture, alt, title }
      },
    })),
  ],
  // Browsers would load any `img` at once, also from elsewhere, before the view below takes its place.
  renderHTML: ({ node }) => ['span', { 'data-picture': uploads.get().get(node.attrs.src)?.media === null ? node.attrs.src : (addressOf(node.attrs.src) ?? node.attrs.src), 'data-alt': node.attrs.alt, 'data-title': node.attrs.title }, node.attrs.alt],
  addNodeView: () => ReactNodeViewRenderer(ImageView, { as: 'span' }),
})

const raw = (name: 'rawBlock' | 'rawInline', tag: 'pre' | 'code') =>
  Node.create({
    name,
    group: tag === 'pre' ? 'block' : 'inline',
    inline: tag === 'code',
    atom: true,
    addAttributes: () => ({ text: { default: '', parseHTML: (element) => element.textContent, renderHTML: () => ({}) } }),
    parseHTML: () => [{ tag: `${tag}[data-raw]`, priority: 100 }],
    renderHTML: ({ node, HTMLAttributes }) => [tag, mergeAttributes(HTMLAttributes, { 'data-raw': '' }), node.attrs.text],
  })

/** A cell of a Markdown table is one line of text, and never wider than one column. */
const align = {
  default: null,
  parseHTML(element: HTMLElement) {
    const align = element.style.textAlign || element.getAttribute('align')
    return align && ['left', 'center', 'right'].includes(align) ? align : null
  },
  renderHTML: ({ align }: { align?: string | null }) => (align ? { style: `text-align: ${align}` } : {}),
}
const single = { default: 1, rendered: false, parseHTML: () => 1 }
const cell = {
  content: 'paragraph+',
  addAttributes(this: { parent: (() => object) | null | undefined }) {
    return { ...this.parent?.(), colspan: single, rowspan: single, align }
  },
}

const CHECKBOX = 'input[type="checkbox"]'
const BOXED_ITEM = `li:has(> ${CHECKBOX}, > p > ${CHECKBOX})`

/** Checklists as other pages have them, and Sprout where text is only shown. */
const checklist = [
  TaskList.extend({
    parseHTML() { return [...this.parent!()!, { tag: `:is(ul, ol):has(> li > ${CHECKBOX}, > li > p > ${CHECKBOX})`, priority: 60 }] },
    // Checklists are shown without numbers, but a numbered one stays that in its Markdown.
    addAttributes: () => ({
      start: {
        default: null,
        parseHTML: (list) => (list instanceof HTMLOListElement ? list.start : list.dataset.start ? Number(list.dataset.start) : null),
        renderHTML: ({ start }) => (start === null ? {} : { 'data-start': start }),
      },
    }),
  }),
  TaskItem.extend({
    parseHTML() { return [...this.parent!()!, { tag: BOXED_ITEM, priority: 60 }] },
    addAttributes() {
      const { checked } = this.parent!() as { checked: object }
      const parseHTML = (item: HTMLElement) => item.dataset.checked === 'true' || Boolean(item.querySelector(`:scope > ${CHECKBOX}, :scope > p > ${CHECKBOX}`)?.hasAttribute('checked'))
      return { checked: { ...checked, parseHTML } }
    },
  }).configure({ nested: true }),
]

/** Marks who is mentioned, as the text will once it is saved. */
const Mentions = Extension.create<{ members: () => Member[] }>({
  name: 'mentions',
  addProseMirrorPlugins() {
    const { members } = this.options
    const find = (doc: DocumentNode) => {
      const names = namesOf(members())
      const found: Decoration[] = []
      const everywhere = new RegExp(MENTION, 'gi')
      doc.descendants((node, position) => {
        if (node.type.spec.code) return false
        if (!node.text?.includes('@') || node.marks.some((mark) => mark.type.name === 'code')) return
        for (const match of node.text.matchAll(everywhere)) {
          const mention = readMention(match[0], names)
          const from = position + match.index
          if (mention) found.push(Decoration.inline(from, from + mention.length, { class: styles.mention, title: mention.name }))
        }
      })
      return DecorationSet.create(doc, found)
    }
    const key = new PluginKey<DecorationSet>('mentions')
    return [
      new Plugin({
        key,
        state: {
          init: (_config, { doc }) => find(doc),
          apply: (transaction, before) => (transaction.docChanged || transaction.getMeta('members') ? find(transaction.doc) : before),
        },
        props: { decorations: (state) => key.getState(state) },
      }),
    ]
  },
})

/** Something between two marks that touch it on the inside, but no word on the outside. */
const between = (mark: string, char: string) => new RegExp(`(?<![\\p{L}\\p{N}${char}])${mark}([^\\s${char}](?:[^${char}]*[^\\s${char}])?)${mark}$`, 'u')

/** Formatting as it is typed. Tiptap's own rules take any two stars for it, as in `2 * 3 * 4`, and also those within code. */
const Marks = Extension.create({
  name: 'marks',
  addInputRules() {
    const { marks } = this.editor.schema
    const rule = (find: RegExp, type: MarkType) =>
      new InputRule({
        find,
        handler({ state: { tr, doc }, range: { from, to }, match: [all, words] }) {
          const size = (all.length - words.length) / 2
          const before = doc.textBetween(doc.resolve(from).start(), from, '\n', '\uFFFC')
          const isInCode = doc.rangeHasMark(from, from + size, marks.code) || before.split('`').length % 2 === 0
          if (isInCode) return null
          tr.delete(from + size + words.length, to).delete(from, from + size)
          tr.addMark(from, from + words.length, type.create()).removeStoredMark(type)
        },
      })
    return [
      rule(between('\\*\\*', '*'), marks.bold),
      rule(between('__', '_'), marks.bold),
      rule(between('\\*', '*'), marks.italic),
      rule(between('_', '_'), marks.italic),
      rule(between('~~', '~'), marks.strike),
    ]
  },
})
export const INPUT_RULES = ['marks', 'keys', 'code', 'link', 'heading', 'blockquote', 'bulletList', 'orderedList', 'taskItem', 'codeBlock', 'horizontalRule']

/** What was pasted last can be selected as a whole, such as a line across. The next key goes after it, not in its place. */
const AfterPaste = Extension.create({
  name: 'afterPaste',
  addProseMirrorPlugins: () => [
    new Plugin({
      appendTransaction(transactions, _before, { tr, doc, selection, schema }) {
        if (!transactions.some((transaction) => transaction.getMeta('paste')) || !(selection instanceof NodeSelection) || !selection.node.isBlock) return null
        const { to } = selection
        if (!doc.resolve(to).nodeAfter?.isTextblock) tr.insert(to, schema.nodes.paragraph.create())
        return tr.setSelection(TextSelection.create(tr.doc, to + 1))
      },
    }),
  ],
})

/** Keys that Tiptap has none for, or others than Linear. */
const Keys = Extension.create<{ link: () => boolean; attach: () => boolean }>({
  name: 'keys',
  priority: 1000,
  addKeyboardShortcuts() {
    const { editor } = this
    const nextCell = () => editor.isActive('table') && (editor.commands.goToNextCell() || true)
    return {
      'Mod-k': () => this.options.link(),
      'Mod-Shift-u': () => this.options.attach(),
      'Mod-Shift-x': () => editor.commands.toggleStrike(),
      'Mod-Shift-7': () => editor.commands.toggleTaskList(),
      'Mod-Shift-8': () => editor.commands.toggleBulletList(),
      'Mod-Shift-9': () => editor.commands.toggleOrderedList(),
      'Mod-Shift-\\': () => editor.commands.toggleCodeBlock(),
      Enter: nextCell,
      'Shift-Enter': nextCell,
      Escape: () => editor.commands.blur(),
      // Those who press it wherever the browser would go on to the next field are taken by surprise.
      Tab: () =>
        !editor.isActive('table') &&
        !editor.isActive('codeBlock') &&
        (editor.isActive('listItem') || editor.isActive('taskItem')) &&
        (editor.commands.sinkListItem('listItem') || editor.commands.sinkListItem('taskItem') || true),
    }
  },
  // Whoever types `[] ` at the start of a line means a checkbox, as with `[ ] `.
  addInputRules() {
    const { editor } = this
    return [
      new InputRule({
        find: /^\[\] $/,
        handler: ({ range, chain }) => {
          if (editor.isActive('paragraph')) chain().deleteRange(range).toggleTaskList().run()
        },
      }),
    ]
  },
})

export const extensionsFor = ({ placeholder, members, link, attach }: { placeholder: string; members: () => Member[]; link: () => boolean; attach: () => boolean }): Extensions => [
  StarterKit.configure({
    underline: false,
    code: false,
    codeBlock: { enableTabIndentation: true, tabSize: 2 },
    trailingNode: { notAfter: ['heading', 'bulletList', 'orderedList', 'taskList', 'blockquote'] },
    link: {
      openOnClick: false,
      defaultProtocol: 'https',
      markdownLinks: true,
      // Without a colon it cannot be a script.
      isAllowedUri: (address) => isAllowedLink(address) || /^(www\.[^\s:]+|[^\s:/@]+@[^\s:/@]+)$/i.test(address),
      // Names such as README.md look like addresses too.
      shouldAutoLink: (address) => /^(https?:\/\/|www\.)|@/i.test(address),
    },
  }),
  // By itself it takes the place of every other mark, such as a link around it.
  Code.extend({ excludes: '' }),
  ...checklist,
  TableKit.configure({ table: { resizable: false }, tableCell: false, tableHeader: false }),
  TableCell.extend(cell),
  TableHeader.extend(cell),
  Picture,
  raw('rawBlock', 'pre'),
  raw('rawInline', 'code'),
  Placeholder.configure({ placeholder }),
  Marks,
  AfterPaste,
  Mentions.configure({ members }),
  Keys.configure({ link, attach }),
]
