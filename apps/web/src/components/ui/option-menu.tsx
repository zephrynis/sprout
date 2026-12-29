import { PlusSignIcon } from '@hugeicons/core-free-icons'
import * as Popover from '@radix-ui/react-popover'
import { useRef, useState, type ComponentProps, type KeyboardEvent, type ReactNode } from 'react'
import { ApiError } from '@/lib/api/client'
import type { ShortcutId } from '@/lib/shortcuts'
import { Icon } from './lib/icons'
import { type MenuOption, OptionList, focusOptionSearch } from './option-list'
import styles from './option-menu.module.css'

export type { MenuOption } from './option-list'

/** Radio values must be strings, so "nobody" needs a stand-in. */
export const NONE = '__none__'

/** Keeps a menu where it opened, even if what is picked in it resizes or moves what opened it. */
export const anchorAt = (rect: DOMRect) => ({ getBoundingClientRect: () => rect })

/** The surface a list of options opens on, beside what opened it. */
export function OptionPopover({ className, ...props }: ComponentProps<typeof Popover.Content>) {
  return (
    <Popover.Portal>
      <Popover.Content
        sideOffset={6}
        collisionPadding={12}
        onOpenAutoFocus={(event) => {
          event.preventDefault()
          focusOptionSearch(event.currentTarget as HTMLElement)
        }}
        {...props}
        className={[styles.popover, className].filter(Boolean).join(' ')}
      />
    </Popover.Portal>
  )
}

/**
 * A small field at the foot of a menu for adding a new option (a label, a project). Enter or the + button adds it.
 * Keys stay in the field.
 */
export function MenuCreateField({
  placeholder,
  pending,
  error,
  onCreate,
}: {
  placeholder: string
  pending: boolean
  error: unknown
  /** Called with the trimmed name; clear happens here once it is sent. */
  onCreate: (name: string) => void
}) {
  const [name, setName] = useState('')
  const trimmed = name.trim()
  function add() {
    if (!trimmed || pending) return
    onCreate(trimmed)
    setName('')
  }
  return (
    <div className={styles.create}>
      <div className={styles.createRow}>
        <input
          value={name}
          onChange={(event) => setName(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === 'Escape') return
            event.stopPropagation()
            if (event.key === 'Enter') {
              event.preventDefault()
              add()
            }
          }}
          placeholder={placeholder}
          aria-label={placeholder}
          className={styles.input}
        />
        <button
          type="button"
          className={styles.add}
          aria-label={`Add ${placeholder.replace(/^New /, '').toLowerCase()}`}
          disabled={!trimmed || pending}
          onClick={add}
        >
          <Icon icon={PlusSignIcon} size={16} />
        </button>
      </div>
      {error ? (
        <p role="alert" className={styles.error}>
          {error instanceof ApiError ? error.message : 'Could not add it. Try again.'}
        </p>
      ) : null}
    </div>
  )
}

interface MenuProps {
  label: string
  options: MenuOption[]
  trigger: ReactNode
  /** Extra content under the options, e.g. a field for adding one. */
  footer?: ReactNode
  align?: 'start' | 'end'
  /** The keys that also open it, shown beside the search. */
  shortcut?: ShortcutId
  /** Lets number keys pick, counting from here. */
  numbersFrom?: 0 | 1
}

/** Arrow Down opens a menu from its button, as it does everywhere else. */
const openOnArrow = (open: () => void) => (event: KeyboardEvent) => {
  if (event.key !== 'ArrowDown') return
  event.preventDefault()
  open()
}

/** Picks one value from a menu. `trigger` is the button that opens it. */
export function PickMenu({
  value,
  onChange,
  trigger,
  align = 'start',
  ...list
}: MenuProps & { value: string; onChange: (value: string) => void }) {
  const [open, setOpen] = useState(false)
  return (
    <Popover.Root modal open={open} onOpenChange={setOpen}>
      <Popover.Trigger asChild onKeyDown={openOnArrow(() => setOpen(true))}>
        {trigger}
      </Popover.Trigger>
      <OptionPopover align={align} aria-label={list.label}>
        <OptionList
          {...list}
          checked={[value]}
          onPick={(next) => {
            setOpen(false)
            onChange(next)
          }}
        />
      </OptionPopover>
    </Popover.Root>
  )
}

/** Ticks any number of values; the menu stays open between ticks. */
export function MultiMenu({
  value,
  onChange,
  trigger,
  align = 'start',
  onOpenChange,
  ...list
}: MenuProps & {
  value: string[]
  onChange: (value: string[]) => void
  /** Shown when there are no options. */
  empty?: string
  /** For loading the options when it opens, or saving once it closes. */
  onOpenChange?: (open: boolean) => void
}) {
  const [open, setOpen] = useState(false)
  const button = useRef<HTMLButtonElement>(null)
  const anchor = useRef<ReturnType<typeof anchorAt>>(null)
  function change(next: boolean) {
    if (next) anchor.current = anchorAt(button.current!.getBoundingClientRect())
    setOpen(next)
    onOpenChange?.(next)
  }
  return (
    <Popover.Root modal open={open} onOpenChange={change}>
      <Popover.Anchor virtualRef={anchor} />
      <Popover.Trigger ref={button} asChild onKeyDown={openOnArrow(() => change(true))}>
        {trigger}
      </Popover.Trigger>
      <OptionPopover align={align} aria-label={list.label}>
        <OptionList
          {...list}
          isMulti
          checked={value}
          onPick={(picked) => onChange(value.includes(picked) ? value.filter((one) => one !== picked) : [...value, picked])}
        />
      </OptionPopover>
    </Popover.Root>
  )
}
