import {
  Attachment01Icon,
  CheckListIcon,
  CodeSquareIcon,
  Delete02Icon,
  Heading01Icon,
  Heading02Icon,
  Heading03Icon,
  LeftToRightListBulletIcon,
  LeftToRightListNumberIcon,
  MinusSignIcon,
  PlusSignIcon,
  QuoteUpIcon,
  LayoutTable01Icon,
} from '@hugeicons/core-free-icons'
import type { ChainedCommands, Editor } from '@tiptap/core'
import { type ReactNode, useEffect, useId, useRef, useState } from 'react'
import { Avatar } from '@/components/ui/avatar/avatar'
import menuStyles from '@/components/ui/dropdown-menu/dropdown-menu.module.css'
import { Keycaps } from '@/components/ui/keys'
import { Icon } from '@/components/ui/lib/icons'
import listStyles from '@/components/ui/option-list.module.css'
import optionStyles from '@/components/ui/option-menu.module.css'
import type { Member } from '@/lib/api/client'
import { useFloat } from './float'
import styles from './rich-text.module.css'

/** An @ or a slash and what follows it, up to the cursor. */
const TYPING = /(?:(?<![a-z0-9@/])(@)([\p{L}\p{M}\p{N}._-]*)|(?<=^|\s)(\/)([\p{L}\p{N}]*))$/iu
const MOST_MEMBERS = 6

interface Suggestion {
  key: string
  label: string
  note?: ReactNode
  icon: ReactNode
  /** Goes on after what was typed has been taken away. */
  pick: (chain: ChainedCommands) => ChainedCommands
}

interface Command {
  label: string
  icon: typeof PlusSignIcon
  /** What else people call it. */
  words?: string
  /** What to type instead, or the keys to press. */
  typed?: string
  keys?: string
  pick: Suggestion['pick']
}

const BLOCKS: Command[] = [
  { label: 'Heading 1', icon: Heading01Icon, words: 'title h1', typed: '#', pick: (chain) => chain.setHeading({ level: 1 }) },
  { label: 'Heading 2', icon: Heading02Icon, words: 'title h2', typed: '##', pick: (chain) => chain.setHeading({ level: 2 }) },
  { label: 'Heading 3', icon: Heading03Icon, words: 'title h3', typed: '###', pick: (chain) => chain.setHeading({ level: 3 }) },
  { label: 'Bulleted list', icon: LeftToRightListBulletIcon, words: 'unordered', typed: '-', pick: (chain) => chain.toggleBulletList() },
  { label: 'Numbered list', icon: LeftToRightListNumberIcon, words: 'ordered', typed: '1.', pick: (chain) => chain.toggleOrderedList() },
  { label: 'Checklist', icon: CheckListIcon, words: 'todo task checkbox', typed: '[ ]', pick: (chain) => chain.toggleTaskList() },
  { label: 'Quote', icon: QuoteUpIcon, words: 'blockquote', typed: '>', pick: (chain) => chain.toggleBlockquote() },
  { label: 'Code block', icon: CodeSquareIcon, words: 'snippet', typed: '```', pick: (chain) => chain.toggleCodeBlock() },
  { label: 'Table', icon: LayoutTable01Icon, words: 'grid', pick: (chain) => chain.insertTable({ rows: 3, cols: 3, withHeaderRow: true }) },
  { label: 'Divider', icon: MinusSignIcon, words: 'line rule separator', typed: '---', pick: (chain) => chain.setHorizontalRule() },
]

const IN_TABLE: Command[] = [
  { label: 'Add row', icon: PlusSignIcon, pick: (chain) => chain.addRowAfter() },
  { label: 'Add column', icon: PlusSignIcon, pick: (chain) => chain.addColumnAfter() },
  { label: 'Delete row', icon: Delete02Icon, words: 'remove', pick: (chain) => chain.deleteRow() },
  { label: 'Delete column', icon: Delete02Icon, words: 'remove', pick: (chain) => chain.deleteColumn() },
  { label: 'Delete table', icon: Delete02Icon, words: 'remove', pick: (chain) => chain.deleteTable() },
]

/** What was typed in full comes first. */
function rank({ name, username }: Member, query: string) {
  if (username === query) return 0
  return username.startsWith(query) || name.toLowerCase().startsWith(query) ? 1 : 2
}

const suggestMembers = (members: Member[], query: string): Suggestion[] =>
  members
    .filter(({ name, username }) => `${name} ${username}`.toLowerCase().includes(query))
    .sort((a, b) => rank(a, query) - rank(b, query))
    .slice(0, MOST_MEMBERS)
    .map(({ id, name, username }) => ({
      key: id,
      label: name,
      note: `@${username}`,
      icon: <Avatar name={name} size="sm" className={optionStyles.avatar} aria-hidden="true" />,
      pick: (chain) => chain.insertContent({ type: 'text', text: `@${username} ` }),
    }))

const suggestCommands = (commands: Command[], query: string): Suggestion[] =>
  commands
    .filter(({ label, words = '' }) => `${label} ${words}`.toLowerCase().split(' ').some((word) => word.startsWith(query)) || label.toLowerCase().replaceAll(' ', '').startsWith(query))
    .map(({ label, icon, typed, keys, pick }) => ({
      key: label,
      label,
      note: keys ? <Keycaps keys={keys} /> : typed,
      icon: <Icon icon={icon} size={16} />,
      pick,
    }))

interface Typed {
  from: number
  to: number
  isCommand: boolean
  query: string
}

/** What was typed up to the cursor, if it asks for suggestions. */
function readTyped({ state }: Editor): Typed | null {
  const { $from, empty, from } = state.selection
  const { parent, parentOffset } = $from
  if (!empty || !parent.isTextblock || parent.type.spec.code || $from.marks().some((mark) => mark.type.name === 'code')) return null
  const match = TYPING.exec(parent.textBetween(0, parentOffset, '\n', '\uFFFC'))
  if (!match) return null
  return { from: from - parentOffset + match.index, to: from, isCommand: Boolean(match[3]), query: (match[2] ?? match[4]).toLowerCase() }
}

/** Offers members while someone types an @, and what can be put into the text after a slash. */
export function SuggestionMenu({ editor, members, onAttach }: { editor: Editor; members: Member[]; onAttach?: () => void }) {
  const id = useId()
  const menu = useRef<HTMLUListElement>(null)
  const [typed, setTyped] = useState<Typed | null>(null)
  const [picked, setPicked] = useState(0)
  /** Where Escape was pressed, which stays without a menu. */
  const dismissed = useRef<number>(undefined)

  let options: Suggestion[] = []
  if (typed?.isCommand) {
    const attach: Command = { label: 'Image, video or file', icon: Attachment01Icon, words: 'media picture attachment upload photo', keys: 'mod+shift+u', pick: (chain) => chain }
    const isInTable = editor.isActive('table')
    options = suggestCommands([...(isInTable ? IN_TABLE : BLOCKS), ...(onAttach ? [attach] : [])], typed.query)
    if (onAttach) options = options.map((option) => (option.key === attach.label ? { ...option, pick: (chain) => (setTimeout(onAttach), chain) } : option))
  } else if (typed) options = suggestMembers(members, typed.query)
  const isOpen = options.length > 0

  useEffect(() => {
    function onTransaction({ transaction }: { transaction: { docChanged: boolean; selectionSet: boolean } }) {
      if (!transaction.docChanged && !transaction.selectionSet) return
      const next = editor.isFocused ? readTyped(editor) : null
      if (next?.from !== dismissed.current) dismissed.current = undefined
      // Going to a name that is there already asks for nothing.
      setTyped((current) => (next && next.from !== dismissed.current && (current || transaction.docChanged) ? next : null))
      setPicked(0)
    }
    const onBlur = () => setTyped(null)
    editor.on('transaction', onTransaction)
    editor.on('blur', onBlur)
    return () => {
      editor.off('transaction', onTransaction)
      editor.off('blur', onBlur)
    }
  }, [editor])

  useFloat(menu, isOpen, 'below', () => editor.view.coordsAtPos(typed!.from))

  function choose({ pick }: Suggestion) {
    if (typed) pick(editor.chain().focus().deleteRange(typed)).run()
    setTyped(null)
  }

  useEffect(() => {
    if (!isOpen) return
    const text = editor.view.dom
    function onKeyDown(event: KeyboardEvent) {
      // Safari says that composing is over before the key that ends it.
      if (!text.contains(event.target as Node) || event.isComposing || event.keyCode === 229) return
      // Sending empties the text without anyone typing.
      if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) return setTyped(null)
      if (event.ctrlKey || event.metaKey || event.altKey || event.shiftKey) return
      if (event.key === 'Escape') {
        dismissed.current = typed?.from
        setTyped(null)
      } else if (event.key === 'ArrowDown') setPicked((picked + 1) % options.length)
      else if (event.key === 'ArrowUp') setPicked((picked + options.length - 1) % options.length)
      else if (event.key === 'Enter' || event.key === 'Tab') choose(options[picked])
      else return
      event.preventDefault()
      event.stopPropagation()
    }
    text.setAttribute('aria-autocomplete', 'list')
    text.setAttribute('aria-controls', id)
    text.setAttribute('aria-activedescendant', `${id}-${picked}`)
    document.getElementById(`${id}-${picked}`)?.scrollIntoView({ block: 'nearest' })
    // Before a dialog closes on Escape, or a form is sent.
    window.addEventListener('keydown', onKeyDown, true)
    return () => {
      text.removeAttribute('aria-autocomplete')
      text.removeAttribute('aria-controls')
      text.removeAttribute('aria-activedescendant')
      window.removeEventListener('keydown', onKeyDown, true)
    }
  })

  if (!isOpen) return null
  return (
    <ul ref={menu} id={id} popover="manual" role="listbox" aria-label={typed!.isCommand ? 'Insert' : 'Members'} className={`${menuStyles.menu} ${styles.menu}`}>
      {options.map((option, index) => (
        <li
          key={option.key}
          id={`${id}-${index}`}
          role="option"
          aria-selected={index === picked}
          className={`${menuStyles.item} ${styles.item}`}
          onPointerMove={() => index !== picked && setPicked(index)}
          // The cursor stays in the text.
          onMouseDown={(event) => event.preventDefault()}
          onClick={() => choose(option)}
        >
          <span className={listStyles.icon}>{option.icon}</span>
          <span className={listStyles.label}>{option.label}</span>
          <span className={listStyles.note}>{option.note}</span>
        </li>
      ))}
    </ul>
  )
}
