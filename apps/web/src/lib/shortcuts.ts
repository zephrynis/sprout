import { useEffect, useRef } from 'react'

interface Shortcut {
  /** The first is the one shown. `mod` is Cmd on a Mac and Ctrl elsewhere; keys with a space between are pressed one after the other. */
  keys: string[]
  label: string
  group: 'General' | 'Go to' | 'Lists' | 'Issues' | 'Inbox'
  /** Keeps going while the key is held. */
  repeats?: boolean
  /** Also works while typing. */
  inFields?: boolean
}

/** Every shortcut. The keys themselves, the hints beside actions and the list behind "?" all come from here. */
export const SHORTCUTS = {
  commands: { keys: ['mod+k'], label: 'Search and run commands', group: 'General', inFields: true },
  create: { keys: ['c'], label: 'New issue', group: 'General' },
  search: { keys: ['/'], label: 'Search this page', group: 'General' },
  undo: { keys: ['mod+z'], label: 'Undo a change to issues', group: 'General' },
  sidebar: { keys: ['mod+b'], label: 'Fold the sidebar', group: 'General' },
  help: { keys: ['?'], label: 'Keyboard shortcuts', group: 'General' },

  goInbox: { keys: ['g i'], label: 'Inbox', group: 'Go to' },
  goMine: { keys: ['g m'], label: 'My issues', group: 'Go to' },
  goIssues: { keys: ['g a'], label: 'All issues', group: 'Go to' },
  goProjects: { keys: ['g p'], label: 'Projects', group: 'Go to' },
  goPulls: { keys: ['g r'], label: 'Pull requests', group: 'Go to' },
  goSettings: { keys: ['g s'], label: 'Settings', group: 'Go to' },

  next: { keys: ['j', 'arrowdown'], label: 'Next', group: 'Lists', repeats: true },
  previous: { keys: ['k', 'arrowup'], label: 'Previous', group: 'Lists', repeats: true },
  open: { keys: ['enter'], label: 'Open', group: 'Lists' },
  select: { keys: ['x'], label: 'Select', group: 'Lists' },
  selectNext: { keys: ['shift+j', 'shift+arrowdown'], label: 'Select down', group: 'Lists', repeats: true },
  selectPrevious: { keys: ['shift+k', 'shift+arrowup'], label: 'Select up', group: 'Lists', repeats: true },
  selectAll: { keys: ['mod+a'], label: 'Select all', group: 'Lists' },
  back: { keys: ['escape'], label: 'Clear, or go back', group: 'Lists' },

  status: { keys: ['s'], label: 'Change status', group: 'Issues' },
  priority: { keys: ['p'], label: 'Change priority', group: 'Issues' },
  assignee: { keys: ['a'], label: 'Assign to', group: 'Issues' },
  assignToMe: { keys: ['i'], label: 'Assign to me', group: 'Issues' },
  labels: { keys: ['l'], label: 'Change labels', group: 'Issues' },
  project: { keys: ['shift+p'], label: 'Move to project', group: 'Issues' },
  deadline: { keys: ['shift+d'], label: 'Set deadline', group: 'Issues' },
  copyKey: { keys: ['mod+.'], label: 'Copy ID', group: 'Issues' },
  copyLink: { keys: ['mod+shift+,'], label: 'Copy link', group: 'Issues' },

  toggleRead: { keys: ['u'], label: 'Mark read or unread', group: 'Inbox' },
  remove: { keys: ['backspace', 'delete'], label: 'Delete notification', group: 'Inbox' },
} as const satisfies Record<string, Shortcut>

export type ShortcutId = keyof typeof SHORTCUTS
/** Answering false leaves the key to whatever is behind this. */
type Handler = (event?: KeyboardEvent) => unknown

const byKeys = new Map(
  (Object.entries(SHORTCUTS) as [ShortcutId, Shortcut][]).flatMap(([id, { keys }]) => keys.map((one) => [one, id] as const)),
)
const prefixes = new Set([...byKeys.keys()].filter((keys) => keys.includes(' ')).map((keys) => keys.split(' ')[0]))
/** For each shortcut, those that want it. The last one goes first. */
const handlers = new Map<ShortcutId, Handler[]>()

const FIELD = 'input:not([type="checkbox"], [type="radio"], [type="button"]), textarea, select, [contenteditable="true"]'
/** Not those that are fading out: the next key is meant for the page already. */
const CLOSING = '[data-state="closed"]'
const LAYER = `:is([role="dialog"], [role="alertdialog"], [role="menu"]):not(${CLOSING}), [role="listbox"][data-state="open"]`
const CHORD_TIMEOUT = 1500
/** Keys that type something else with Shift, and what they are called here. */
const SHIFTED: Record<string, string> = { Comma: ',', Period: '.' }

let prefix = { key: '', at: 0 }

function nameOf(event: KeyboardEvent) {
  const mod = event.metaKey || event.ctrlKey
  let key = event.key.toLowerCase()
  // Alphabets such as Cyrillic have no Latin letters, so there the position of the key counts.
  if (/^Key[A-Z]$/.test(event.code) && /^\p{L}$/u.test(key) && !/[a-z]/.test(key)) key = event.code[3].toLowerCase()
  if (mod && SHIFTED[event.code]) key = SHIFTED[event.code]
  // For "?" and the like, Shift is only how to type them.
  const hasShift = event.shiftKey && (mod || key.length > 1 || /[a-z]/.test(key))
  return `${mod ? 'mod+' : ''}${hasShift ? 'shift+' : ''}${key}`
}

/** Does what a shortcut does. False if nothing on the page wanted it. */
export function runShortcut(id: ShortcutId, event?: KeyboardEvent) {
  return (handlers.get(id) ?? []).toReversed().some((handler) => handler(event) !== false)
}

function onKeyDown(event: KeyboardEvent) {
  if (event.defaultPrevented || event.isComposing || event.altKey) return
  const target = event.composedPath()[0]
  const element = target instanceof Element ? target : document.body
  if (document.querySelector(LAYER)) return

  const key = nameOf(event)
  const isTyping = element.closest(FIELD) !== null && !element.closest(CLOSING)
  if (isTyping && key === 'escape' && !(element instanceof HTMLInputElement && element.value)) {
    // After the field has dealt with Escape itself, such as by going back to the saved text.
    requestAnimationFrame(() => (element as HTMLElement).blur())
    return
  }

  const isChord = prefix.key !== '' && event.timeStamp - prefix.at < CHORD_TIMEOUT
  const id = byKeys.get(isChord ? `${prefix.key} ${key}` : key)
  prefix = { key: '', at: 0 }
  if (!id) {
    if (!isTyping && !isChord && prefixes.has(key)) prefix = { key, at: event.timeStamp }
    return
  }
  const shortcut: Shortcut = SHORTCUTS[id]
  if (isTyping && !shortcut.inFields) return
  if (event.repeat && !shortcut.repeats) return
  // On a link or button Enter already means something.
  if (key === 'enter' && element.closest('a, button')) return
  if (runShortcut(id, event)) event.preventDefault()
}

/**
 * Answers a shortcut while this is on the page. Where several do, the one that appeared last goes first, and those
 * for the whole app (`isGlobal`) go after the rest.
 */
export function useShortcut(id: ShortcutId, run: Handler, { enabled = true, isGlobal = false } = {}) {
  const latest = useRef(run)
  useEffect(() => {
    latest.current = run
  })
  useEffect(() => {
    if (!enabled) return
    const handler: Handler = (event) => latest.current(event)
    const others = handlers.get(id) ?? []
    handlers.set(id, isGlobal ? [handler, ...others] : [...others, handler])
    return () => void handlers.set(id, (handlers.get(id) ?? []).filter((one) => one !== handler))
  }, [id, enabled, isGlobal])
}

/** Starts listening. For the root of the app. */
export function useShortcuts() {
  useEffect(() => {
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [])
}

const isMac = typeof navigator !== 'undefined' && /mac|iphone|ipad/i.test(navigator.userAgent)
const NAMES: Record<string, string> = {
  mod: isMac ? '⌘' : 'Ctrl',
  shift: isMac ? '⇧' : 'Shift',
  arrowdown: '↓',
  arrowup: '↑',
  enter: isMac ? '↵' : 'Enter',
  escape: 'Esc',
  backspace: isMac ? '⌫' : 'Backspace',
  delete: 'Del',
}

/** The keys as they are printed on a keyboard: each step of the shortcut, and the keys held together in it. */
export const printed = (keys: string) =>
  keys.split(' ').map((step) => step.split('+').map((key) => NAMES[key] ?? key.toUpperCase()))
