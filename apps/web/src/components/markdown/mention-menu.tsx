import { useEffect, useId, useRef, useState, type RefObject } from 'react'
import { Avatar } from '@/components/ui/avatar/avatar'
import menuStyles from '@/components/ui/dropdown-menu/dropdown-menu.module.css'
import optionStyles from '@/components/ui/option-menu.module.css'
import type { Member } from '@/lib/api/client'
import styles from './mention-menu.module.css'

/** An @ and what follows it, up to the cursor. */
const TYPING = /(?<![a-z0-9@/])@([\p{L}\p{M}\p{N}._-]*)$/iu
const MAX_OPTIONS = 6
/** Between the menu and the line it belongs to, and between it and the edges of the window. */
const GAP = 6

/** What was typed in full comes first. Those without a username come last: they are only shown so that nobody wonders where they are. */
function rank({ name, username }: Member, query: string) {
  if (!username) return 3
  if (username === query) return 0
  return username.startsWith(query) || name.toLowerCase().startsWith(query) ? 1 : 2
}

/** Where on the screen a character of a textarea is, which browsers only tell of other elements: so of a copy. */
function placeOf(textarea: HTMLTextAreaElement, index: number) {
  const copy = document.createElement('div')
  const style = getComputedStyle(textarea)
  for (const name of style) copy.style.setProperty(name, style.getPropertyValue(name))
  Object.assign(copy.style, { position: 'fixed', inset: '0 auto auto 0', visibility: 'hidden' })
  const rest = document.createElement('span')
  rest.textContent = textarea.value.slice(index)
  copy.append(textarea.value.slice(0, index), rest)
  document.body.append(copy)
  const from = copy.getBoundingClientRect()
  const [line] = rest.getClientRects()
  copy.remove()
  const box = textarea.getBoundingClientRect()
  const top = box.top + line.top - from.top - textarea.scrollTop
  return { left: box.left + line.left - from.left, top, bottom: top + line.height }
}

/** Offers the members while someone types an @ in a textarea, and completes their username. */
export function MentionMenu({ field, members }: { field: RefObject<HTMLTextAreaElement | null>; members: Member[] }) {
  const id = useId()
  const menu = useRef<HTMLUListElement>(null)
  const [typed, setTyped] = useState<{ at: number; query: string } | null>(null)
  const [picked, setPicked] = useState(0)
  /** The @ that Escape was pressed at, which stays without a menu. */
  const dismissed = useRef<number>(undefined)

  const options = typed
    ? members
        .filter(({ name, username }) => `${name} ${username ?? ''}`.toLowerCase().includes(typed.query))
        .sort((a, b) => rank(a, typed.query) - rank(b, typed.query))
        .slice(0, MAX_OPTIONS)
    : []
  const choices = options.filter(({ username }) => username).length
  const isOpen = options.length > 0
  const at = typed?.at

  useEffect(() => {
    function read() {
      const { value, selectionEnd } = field.current!
      const match = TYPING.exec(value.slice(0, selectionEnd))
      if (match?.index !== dismissed.current) dismissed.current = undefined
      return match && match.index !== dismissed.current ? { at: match.index, query: match[1].toLowerCase() } : null
    }
    // On the document, so that the textarea has already grown with its text.
    function onInput(event: Event) {
      if (event.target !== field.current) return
      setTyped(read())
      setPicked(0)
    }
    function onSelectionChange() {
      setTyped((current) => current && read())
      setPicked(0)
    }
    const onFocusOut = () => setTyped(null)
    document.addEventListener('input', onInput)
    document.addEventListener('selectionchange', onSelectionChange)
    document.addEventListener('focusout', onFocusOut)
    return () => {
      document.removeEventListener('input', onInput)
      document.removeEventListener('selectionchange', onSelectionChange)
      document.removeEventListener('focusout', onFocusOut)
    }
  }, [field])

  useEffect(() => {
    if (!isOpen || at === undefined) return
    const list = menu.current!
    function place() {
      const { left, top, bottom } = placeOf(field.current!, at!)
      // What a phone's keyboard leaves visible.
      const { offsetTop, height } = window.visualViewport!
      const fitsBelow = bottom + GAP + list.offsetHeight + GAP <= offsetTop + height
      list.style.top = `${Math.max(offsetTop + GAP, fitsBelow ? bottom + GAP : top - GAP - list.offsetHeight)}px`
      list.style.left = `${Math.max(GAP, Math.min(left, window.innerWidth - list.offsetWidth - GAP))}px`
    }
    // Above everything else, including the dialog it may be in.
    if (!list.matches(':popover-open')) list.showPopover()
    place()
    window.addEventListener('scroll', place, true)
    window.addEventListener('resize', place)
    return () => {
      window.removeEventListener('scroll', place, true)
      window.removeEventListener('resize', place)
    }
  }, [field, isOpen, at, options.length])

  function choose({ username }: Member) {
    if (!username || !typed) return
    const textarea = field.current!
    textarea.setSelectionRange(typed.at, textarea.selectionEnd)
    // Unlike setting the value, this can be undone, and counts as typing for whoever listens.
    document.execCommand('insertText', false, `@${username} `)
  }

  useEffect(() => {
    const textarea = field.current
    if (!isOpen || !textarea) return
    function onKeyDown(event: KeyboardEvent) {
      // Sending empties the textarea without anyone typing.
      if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) return setTyped(null)
      if (event.target !== textarea || event.isComposing || event.ctrlKey || event.metaKey || event.altKey || event.shiftKey) return
      if (event.key === 'Escape') {
        dismissed.current = at
        setTyped(null)
      } else if (choices === 0) return
      else if (event.key === 'ArrowDown') setPicked((picked + 1) % choices)
      else if (event.key === 'ArrowUp') setPicked((picked + choices - 1) % choices)
      else if (event.key === 'Enter' || event.key === 'Tab') choose(options[picked])
      else return
      event.preventDefault()
      event.stopPropagation()
    }
    textarea.setAttribute('aria-autocomplete', 'list')
    textarea.setAttribute('aria-controls', id)
    if (choices > 0) textarea.setAttribute('aria-activedescendant', `${id}-${picked}`)
    // Before a dialog closes on Escape, or a form is sent.
    window.addEventListener('keydown', onKeyDown, true)
    return () => {
      textarea.removeAttribute('aria-autocomplete')
      textarea.removeAttribute('aria-controls')
      textarea.removeAttribute('aria-activedescendant')
      window.removeEventListener('keydown', onKeyDown, true)
    }
  })

  if (!isOpen) return null
  return (
    <ul ref={menu} id={id} popover="manual" role="listbox" aria-label="Members" className={`${menuStyles.menu} ${styles.menu}`}>
      {options.map((member, index) => (
        <li
          key={member.id}
          id={`${id}-${index}`}
          role="option"
          aria-selected={member.username !== null && index === picked}
          aria-disabled={member.username === null}
          className={`${menuStyles.item} ${styles.item}`}
          onPointerMove={() => member.username && setPicked(index)}
          // The cursor stays in the text.
          onMouseDown={(event) => event.preventDefault()}
          onClick={() => choose(member)}
        >
          <Avatar name={member.name} size="sm" className={optionStyles.avatar} aria-hidden="true" />
          <span className={optionStyles.label}>{member.name}</span>
          <span className={optionStyles.count}>{member.username ? `@${member.username}` : 'No username'}</span>
        </li>
      ))}
    </ul>
  )
}
