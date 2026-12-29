import { MinusSignIcon, Search01Icon, Tick02Icon } from '@hugeicons/core-free-icons'
import { useId, useLayoutEffect, useRef, useState, type KeyboardEvent, type PointerEvent, type ReactNode } from 'react'
import type { ShortcutId } from '@/lib/shortcuts'
import { Keys } from './keys'
import { Icon } from './lib/icons'
import styles from './option-list.module.css'

export interface MenuOption {
  value: string
  label: string
  icon?: ReactNode
  /** Shown at the row's end, e.g. how many issues have this value. */
  count?: number
  /** A word shown at the row's end. */
  note?: string
  /** Quiet text before the label, e.g. the key of an issue. */
  prefix?: string
  /** Other words that find it. */
  keywords?: string
  /** Heading above the first option that names it. */
  group?: string
  /** The keys that do the same. */
  shortcut?: ShortcutId
  /** Only offered once something is typed. */
  isHidden?: boolean
}

/** Options whose text has every word typed. Those that start with it go first, and so does the group of the best one. */
export function findOptions(options: MenuOption[], query: string) {
  const needle = query.trim().toLowerCase()
  if (!needle) return options.filter((option) => !option.isHidden)
  const words = needle.split(/\s+/)
  const found = options.flatMap((option) => {
    const label = option.label.toLowerCase()
    const text = `${option.prefix ?? ''} ${label} ${option.keywords ?? ''}`.toLowerCase()
    if (!words.every((word) => text.includes(word))) return []
    const rank = label.startsWith(needle) || option.prefix?.toLowerCase() === needle ? 0 : text.includes(` ${needle}`) ? 1 : 2
    return [{ option, rank }]
  })
  // Sorting keeps the order of equals, so the group that a rank is first met in is the one that goes first.
  found.sort((a, b) => a.rank - b.rank)
  const groups = [...new Set(found.map(({ option }) => option.group))]
  return groups.flatMap((group) => found.flatMap(({ option }) => (option.group === group ? option : [])))
}

const MOST_SHOWN = 100

/**
 * A field to search in, above the options that match. Focus stays in the field, and the arrow keys, Enter and the
 * pointer share one highlight. Every menu that picks something, and the command menu, is one of these.
 */
export function OptionList({
  label,
  options,
  checked = [],
  mixed = [],
  isMulti = false,
  placeholder = `${label}…`,
  shortcut,
  numbersFrom,
  empty = 'Nothing matches',
  footer,
  isLarge = false,
  onPick,
  onBack,
}: {
  label: string
  options: MenuOption[]
  checked?: string[]
  /** Values that only some of what is being changed have. */
  mixed?: string[]
  isMulti?: boolean
  placeholder?: string
  /** The keys that open this list, shown so that they can be learned. */
  shortcut?: ShortcutId
  /** Lets number keys pick, counting from here. */
  numbersFrom?: 0 | 1
  empty?: string
  /** Extra content under the options, e.g. a field for adding one. */
  footer?: ReactNode
  isLarge?: boolean
  onPick: (value: string) => void
  /** Backspace in the empty field. */
  onBack?: () => void
}) {
  const id = useId()
  const list = useRef<HTMLDivElement>(null)
  const [query, setQuery] = useState('')
  const [active, setActive] = useState<string | undefined>(checked[0])
  const pointer = useRef('')
  const found = findOptions(options, query).slice(0, MOST_SHOWN)
  const index = Math.max(0, found.findIndex((option) => option.value === active))
  const isNumbered = numbersFrom !== undefined && query === ''

  useLayoutEffect(() => {
    list.current?.querySelector('[data-active]')?.scrollIntoView({ block: 'nearest' })
  }, [index, query])

  function onKeyDown(event: KeyboardEvent) {
    if (event.nativeEvent.isComposing || event.altKey) return
    const move = event.key === 'ArrowDown' ? 1 : event.key === 'ArrowUp' ? -1 : 0
    if (move && found.length > 0) {
      setActive(found[(index + move + found.length) % found.length].value)
    } else if (event.key === 'Enter' && !event.metaKey && !event.ctrlKey) {
      if (found[index]) onPick(found[index].value)
    } else if (event.key === 'Backspace' && query === '' && onBack) {
      onBack()
    } else if (isNumbered && /^\d$/.test(event.key) && !event.metaKey && !event.ctrlKey) {
      const option = found[Number(event.key) - numbersFrom]
      if (!option) return
      onPick(option.value)
    } else return
    event.preventDefault()
  }

  /** Options that slide under a pointer that stands still must not take the highlight. */
  function onPointerMove(event: PointerEvent, value: string) {
    const at = `${event.clientX},${event.clientY}`
    if (at === pointer.current) return
    pointer.current = at
    if (value !== active) setActive(value)
  }

  return (
    <div className={styles.root} data-large={isLarge || undefined}>
      <div className={styles.search}>
        {isLarge && <Icon icon={Search01Icon} size={18} className={styles.searchIcon} />}
        <input
          data-option-search=""
          role="combobox"
          aria-label={label}
          aria-expanded="true"
          aria-controls={id}
          aria-activedescendant={found[index] && `${id}-${index}`}
          aria-autocomplete="list"
          autoComplete="off"
          spellCheck={false}
          placeholder={placeholder}
          value={query}
          onChange={(event) => {
            setQuery(event.target.value)
            setActive(undefined)
          }}
          onKeyDown={onKeyDown}
        />
        {shortcut && <Keys id={shortcut} />}
      </div>
      <div ref={list} id={id} role="listbox" aria-label={label} aria-multiselectable={isMulti || undefined} className={styles.options}>
        {found.map((option, at) => {
          const isChecked = checked.includes(option.value)
          const number = at + (numbersFrom ?? 0)
          return (
            <div key={option.value} role="presentation">
              {option.group && option.group !== found[at - 1]?.group && (
                <p className={styles.group} role="presentation">
                  {option.group}
                </p>
              )}
              <div
                id={`${id}-${at}`}
                role="option"
                aria-selected={isChecked}
                data-active={at === index || undefined}
                className={styles.option}
                onPointerMove={(event) => onPointerMove(event, option.value)}
                // Focus belongs in the field.
                onPointerDown={(event) => event.preventDefault()}
                onClick={() => onPick(option.value)}
              >
                {option.icon && (
                  <span className={styles.icon} aria-hidden="true">
                    {option.icon}
                  </span>
                )}
                {option.prefix && <span className={styles.prefix}>{option.prefix}</span>}
                <span className={styles.label}>{option.label}</span>
                {option.count !== undefined && <span className={styles.note}>{option.count}</span>}
                {option.note && <span className={styles.note}>{option.note}</span>}
                {option.shortcut && <Keys id={option.shortcut} />}
                {(isChecked || mixed.includes(option.value)) && (
                  <Icon icon={isChecked ? Tick02Icon : MinusSignIcon} size={16} className={styles.check} />
                )}
                {isNumbered && number < 10 && (
                  <span className={styles.number} aria-hidden="true">
                    {number}
                  </span>
                )}
              </div>
            </div>
          )
        })}
        {found.length === 0 && <p className={styles.empty}>{options.length === 0 ? empty : query ? 'Nothing matches' : 'Type to search'}</p>}
      </div>
      {footer && <div className={styles.footer}>{footer}</div>}
    </div>
  )
}

/** Puts focus in the search field of a list. Not on touch screens, where that would bring up the keyboard. */
export function focusOptionSearch(layer: HTMLElement) {
  const isTouch = window.matchMedia('(pointer: coarse)').matches
  if (isTouch) layer.focus()
  else layer.querySelector<HTMLElement>('[data-option-search]')?.focus()
}
