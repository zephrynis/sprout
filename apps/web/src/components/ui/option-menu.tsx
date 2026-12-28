import { PlusSignIcon, Tick02Icon } from '@hugeicons/core-free-icons'
import * as Menu from '@radix-ui/react-dropdown-menu'
import { useState, type ReactNode } from 'react'
import { ApiError } from '@/lib/api/client'
import menuStyles from './dropdown-menu/dropdown-menu.module.css'
import { Icon } from './lib/icons'
import styles from './option-menu.module.css'

export interface MenuOption {
  value: string
  label: string
  icon?: ReactNode
  /** Shown at the row's end, e.g. how many issues have this value. */
  count?: number
  /** A word shown at the row's end. */
  note?: string
}

/** Radio values must be strings, so "nobody" needs a stand-in. */
export const NONE = '__none__'

function Content({ label, children, align }: { label: string; children: ReactNode; align: 'start' | 'end' }) {
  return (
    <Menu.Portal>
      <Menu.Content
        className={`${menuStyles.menu} ${styles.menu}`}
        align={align}
        sideOffset={6}
        collisionPadding={12}
        loop
      >
        <Menu.Label className={styles.heading}>{label}</Menu.Label>
        {children}
      </Menu.Content>
    </Menu.Portal>
  )
}

function OptionRow({ option }: { option: MenuOption }) {
  return (
    <>
      {option.icon && (
        <span className={`${menuStyles.icon} ${styles.icon}`} aria-hidden="true">
          {option.icon}
        </span>
      )}
      <span className={styles.label}>{option.label}</span>
      {option.count !== undefined && <span className={styles.count}>{option.count}</span>}
      {option.note && <span className={styles.count}>{option.note}</span>}
      <Menu.ItemIndicator className={styles.check}>
        <Icon icon={Tick02Icon} size={16} />
      </Menu.ItemIndicator>
    </>
  )
}

/**
 * A small field at the foot of a menu for adding a new option (a label, a project). Enter or the + button adds it.
 * The menu would treat typing as type-ahead, so keys stay in the field.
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

/** Picks one value from a menu. `trigger` is the button that opens it. */
export function PickMenu({
  label,
  options,
  value,
  onChange,
  trigger,
  footer,
  align = 'start',
}: {
  label: string
  options: MenuOption[]
  value: string
  onChange: (value: string) => void
  trigger: ReactNode
  /** Extra content under the options, e.g. a field for adding one. */
  footer?: ReactNode
  align?: 'start' | 'end'
}) {
  return (
    <Menu.Root>
      <Menu.Trigger asChild>{trigger}</Menu.Trigger>
      <Content label={label} align={align}>
        <Menu.RadioGroup value={value} onValueChange={onChange}>
          {options.map((option) => (
            <Menu.RadioItem
              key={option.value}
              value={option.value}
              className={`${menuStyles.item} ${styles.item}`}
            >
              <OptionRow option={option} />
            </Menu.RadioItem>
          ))}
        </Menu.RadioGroup>
        {footer && (
          <>
            <Menu.Separator className={menuStyles.separator} />
            {footer}
          </>
        )}
      </Content>
    </Menu.Root>
  )
}

/** Ticks any number of values; the menu stays open between ticks. */
export function MultiMenu({
  label,
  options,
  value,
  onChange,
  trigger,
  empty,
  footer,
  align = 'start',
  onOpenChange,
}: {
  label: string
  options: MenuOption[]
  value: string[]
  onChange: (value: string[]) => void
  trigger: ReactNode
  /** Shown when there are no options. */
  empty?: string
  /** Extra content under the options, e.g. a field for adding one. */
  footer?: ReactNode
  align?: 'start' | 'end'
  /** For loading the options when it opens, or saving once it closes. */
  onOpenChange?: (open: boolean) => void
}) {
  return (
    <Menu.Root onOpenChange={onOpenChange}>
      <Menu.Trigger asChild>{trigger}</Menu.Trigger>
      <Content label={label} align={align}>
        {options.length === 0 && empty && <p className={styles.empty}>{empty}</p>}
        {options.map((option) => (
          <Menu.CheckboxItem
            key={option.value}
            checked={value.includes(option.value)}
            onCheckedChange={(on) =>
              onChange(on ? [...value, option.value] : value.filter((other) => other !== option.value))
            }
            onSelect={(event) => event.preventDefault()}
            className={`${menuStyles.item} ${styles.item}`}
          >
            <OptionRow option={option} />
          </Menu.CheckboxItem>
        ))}
        {footer && (
          <>
            <Menu.Separator className={menuStyles.separator} />
            {footer}
          </>
        )}
      </Content>
    </Menu.Root>
  )
}
