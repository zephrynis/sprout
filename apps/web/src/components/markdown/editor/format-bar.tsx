import {
  CheckListIcon,
  CodeIcon,
  LeftToRightListBulletIcon,
  LeftToRightListNumberIcon,
  Link01Icon,
  QuoteUpIcon,
  TextBoldIcon,
  TextItalicIcon,
  TextStrikethroughIcon,
} from '@hugeicons/core-free-icons'
import { type Editor, isTextSelection } from '@tiptap/core'
import { AllSelection } from '@tiptap/pm/state'
import { useEditorState } from '@tiptap/react'
import { type FormEvent, useEffect, useRef, useState } from 'react'
import { Button } from '@/components/ui/button/button'
import { Keycaps } from '@/components/ui/keys'
import keyStyles from '@/components/ui/keys.module.css'
import { Icon } from '@/components/ui/lib/icons'
import { Tooltip } from '@/components/ui/tooltip/tooltip'
import { isAllowedLink } from './extensions'
import { useFloat } from './float'
import styles from './rich-text.module.css'

const ACTIONS = [
  { name: 'bold', label: 'Bold', keys: 'mod+b', icon: TextBoldIcon, run: (editor: Editor) => editor.chain().focus().toggleBold().run() },
  { name: 'italic', label: 'Italic', keys: 'mod+i', icon: TextItalicIcon, run: (editor: Editor) => editor.chain().focus().toggleItalic().run() },
  { name: 'strike', label: 'Strikethrough', keys: 'mod+shift+x', icon: TextStrikethroughIcon, run: (editor: Editor) => editor.chain().focus().toggleStrike().run() },
  { name: 'code', label: 'Code', keys: 'mod+e', icon: CodeIcon, run: (editor: Editor) => editor.chain().focus().toggleCode().run() },
  { name: 'link', label: 'Link', keys: 'mod+k', icon: Link01Icon },
  { name: 'blockquote', label: 'Quote', keys: 'mod+shift+b', icon: QuoteUpIcon, run: (editor: Editor) => editor.chain().focus().toggleBlockquote().run() },
  { name: 'bulletList', label: 'Bulleted list', keys: 'mod+shift+8', icon: LeftToRightListBulletIcon, run: (editor: Editor) => editor.chain().focus().toggleBulletList().run() },
  { name: 'orderedList', label: 'Numbered list', keys: 'mod+shift+9', icon: LeftToRightListNumberIcon, run: (editor: Editor) => editor.chain().focus().toggleOrderedList().run() },
  { name: 'taskList', label: 'Checklist', keys: 'mod+shift+7', icon: CheckListIcon, run: (editor: Editor) => editor.chain().focus().toggleTaskList().run() },
]

/** `example.com` is meant to lead there too. */
const completed = (address: string) => (isAllowedLink(address) || /^[/#.]/.test(address) ? address : address.includes('@') ? `mailto:${address}` : `https://${address}`)

function LinkForm({ editor, onDone }: { editor: Editor; onDone: () => void }) {
  const before = String(editor.getAttributes('link').href ?? '')
  const [address, setAddress] = useState(before)
  const isValid = address.trim() !== '' && isAllowedLink(completed(address.trim()))

  function set(href: string | null) {
    // Only the cursor was in the link, so not all of it is meant to be selected afterwards.
    const { from, to } = editor.state.selection
    const chain = editor.chain().extendMarkRange('link')
    if (href === null) chain.unsetLink().setTextSelection({ from, to }).run()
    // Without a selection there is nothing to turn into a link, so the address itself becomes one.
    else if (editor.state.selection.empty && !before) chain.insertContent({ type: 'text', text: address.trim(), marks: [{ type: 'link', attrs: { href } }] }).run()
    else chain.setLink({ href }).setTextSelection({ from, to }).run()
    // At once: the next key is meant for the text already.
    editor.view.focus()
    onDone()
  }

  function submit(event: FormEvent) {
    event.preventDefault()
    // It may be within the form of a comment.
    event.stopPropagation()
    if (isValid) set(completed(address.trim()))
  }

  return (
    <div className={styles.linkForm}>
      <input
        autoFocus
        aria-label="Address of the link"
        placeholder="Paste or type a link"
        value={address}
        onChange={(event) => setAddress(event.target.value)}
        onFocus={(event) => event.target.select()}
        onKeyDown={(event) => {
          if (event.key === 'Enter' && !event.nativeEvent.isComposing) submit(event)
        }}
      />
      {before && (
        <>
          {isAllowedLink(before) && (
            <Button type="button" variant="ghost" size="sm" onClick={() => window.open(before, '_blank', 'noopener,noreferrer')}>
              Open
            </Button>
          )}
          <Button type="button" variant="ghost" size="sm" onClick={() => set(null)}>
            Remove
          </Button>
        </>
      )}
      <Button type="button" variant="ghost" size="sm" disabled={!isValid} onClick={submit}>
        Apply
      </Button>
    </div>
  )
}

/** Appears over selected text. With `isLinking` it asks for the address of a link instead. */
export function FormatBar({ editor, isLinking, onLinkingChange }: { editor: Editor; isLinking: boolean; onLinkingChange: (isLinking: boolean) => void }) {
  const bar = useRef<HTMLDivElement>(null)
  const [isPressed, setPressed] = useState(false)
  const [dismissed, setDismissed] = useState('')
  const { selection, hasFocus, active } = useEditorState({
    editor,
    selector: ({ editor }) => {
      const { selection, doc } = editor.state
      const { from, to, empty, $from } = selection
      const hasText = (isTextSelection(selection) || selection instanceof AllSelection) && !empty && !$from.parent.type.spec.code && doc.textBetween(from, to).trim() !== ''
      return {
        selection: hasText ? `${from}-${to}` : '',
        hasFocus: editor.isFocused,
        active: ACTIONS.filter(({ name }) => editor.isActive(name)).map(({ name }) => name),
      }
    },
  })
  const isFormatting = selection !== '' && selection !== dismissed && hasFocus && !isPressed
  const isOpen = isLinking || isFormatting

  // Not before all of it is selected.
  useEffect(() => {
    const text = editor.view.dom
    const press = () => setPressed(true)
    const release = () => setPressed(false)
    text.addEventListener('pointerdown', press)
    window.addEventListener('pointerup', release)
    window.addEventListener('pointercancel', release)
    return () => {
      text.removeEventListener('pointerdown', press)
      window.removeEventListener('pointerup', release)
      window.removeEventListener('pointercancel', release)
    }
  }, [editor])

  useEffect(() => {
    if (!isOpen) return
    function onKeyDown(event: KeyboardEvent) {
      if (event.key !== 'Escape' || event.isComposing) return
      event.preventDefault()
      event.stopPropagation()
      if (!isLinking) return setDismissed(selection)
      onLinkingChange(false)
      editor.view.focus()
    }
    // Before a dialog closes.
    window.addEventListener('keydown', onKeyDown, true)
    return () => window.removeEventListener('keydown', onKeyDown, true)
  }, [editor, isOpen, isLinking, onLinkingChange, selection])

  useFloat(bar, isOpen, 'above', () => {
    const { from, to } = editor.state.selection
    const start = editor.view.coordsAtPos(from)
    return { left: start.left, top: start.top, bottom: editor.view.coordsAtPos(to).bottom }
  })

  if (!isOpen) return null
  return (
    <div
      ref={bar}
      popover="manual"
      role={isLinking ? 'group' : 'toolbar'}
      aria-label={isLinking ? 'Link' : 'Formatting'}
      className={styles.bar}
      onBlur={(event) => isLinking && !event.currentTarget.contains(event.relatedTarget) && onLinkingChange(false)}
    >
      {isLinking ? (
        <LinkForm editor={editor} onDone={() => onLinkingChange(false)} />
      ) : (
        ACTIONS.map(({ name, label, keys, icon, run }) => (
          <Tooltip
            key={name}
            content={
              <span className={keyStyles.hint}>
                {label}
                <Keycaps keys={keys} />
              </span>
            }
          >
            <button
              type="button"
              className={styles.action}
              // There are keys for all of these. Tab goes on to what comes after the text.
              tabIndex={-1}
              aria-label={label}
              aria-pressed={active.includes(name)}
              // The text stays selected.
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => (run ? run(editor) : onLinkingChange(true))}
            >
              <Icon icon={icon} size={16} />
            </button>
          </Tooltip>
        ))
      )}
    </div>
  )
}
