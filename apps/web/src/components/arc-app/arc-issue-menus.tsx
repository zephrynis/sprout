import { ArrowDown01Icon, PlusSignIcon, Tick02Icon, UserIcon } from '@hugeicons/core-free-icons'
import * as Menu from '@radix-ui/react-dropdown-menu'
import { useQuery } from '@tanstack/react-query'
import { useState, type ComponentProps, type ReactNode } from 'react'
import { ApiError } from '@/lib/api/client'
import { Avatar } from '@/components/arc-v2/avatar/avatar'
import menuStyles from '@/components/arc-v2/dropdown-menu/dropdown-menu.module.css'
import { Icon } from '@/components/arc-v2/lib/icons'
import { membersQuery } from '@/lib/api/queries'
import type { IssuePriority, IssueStatus, Named } from '@/lib/inbox-data'
import {
  ISSUE_STATUS_LABEL,
  ISSUE_STATUS_ORDER,
  PRIORITY_LABEL,
  PRIORITY_ORDER,
  PriorityGlyph,
  StatusGlyph,
} from './arc-issue-meta'
import styles from './arc-issues.module.css'

export interface MenuOption {
  value: string
  label: string
  icon?: ReactNode
  /** Shown at the row's end, e.g. how many issues have this value. */
  count?: number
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
        <Menu.Label className={styles.menuHeading}>{label}</Menu.Label>
        {children}
      </Menu.Content>
    </Menu.Portal>
  )
}

function OptionRow({ option }: { option: MenuOption }) {
  return (
    <>
      {option.icon && (
        <span className={`${menuStyles.icon} ${styles.menuIcon}`} aria-hidden="true">
          {option.icon}
        </span>
      )}
      <span className={styles.menuLabel}>{option.label}</span>
      {option.count !== undefined && <span className={styles.menuCount}>{option.count}</span>}
      <Menu.ItemIndicator className={styles.menuCheck}>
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
    <div className={styles.menuCreate}>
      <div className={styles.menuCreateRow}>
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
          className={styles.menuInput}
        />
        <button
          type="button"
          className={styles.menuAdd}
          aria-label={`Add ${placeholder.replace(/^New /, '').toLowerCase()}`}
          disabled={!trimmed || pending}
          onClick={add}
        >
          <Icon icon={PlusSignIcon} size={16} />
        </button>
      </div>
      {error ? (
        <p role="alert" className={styles.menuError}>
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
              className={`${menuStyles.item} ${styles.menuItem}`}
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
}) {
  return (
    <Menu.Root>
      <Menu.Trigger asChild>{trigger}</Menu.Trigger>
      <Content label={label} align={align}>
        {options.length === 0 && empty && <p className={styles.menuEmpty}>{empty}</p>}
        {options.map((option) => (
          <Menu.CheckboxItem
            key={option.value}
            checked={value.includes(option.value)}
            onCheckedChange={(on) =>
              onChange(on ? [...value, option.value] : value.filter((other) => other !== option.value))
            }
            onSelect={(event) => event.preventDefault()}
            className={`${menuStyles.item} ${styles.menuItem}`}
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

export const statusOptions = (counts?: Record<string, number>): MenuOption[] =>
  ISSUE_STATUS_ORDER.map((status) => ({
    value: status,
    label: ISSUE_STATUS_LABEL[status],
    icon: <StatusGlyph status={status} className={styles.glyph} />,
    count: counts?.[status],
  }))

export const priorityOptions = (): MenuOption[] =>
  PRIORITY_ORDER.map((priority) => ({
    value: priority,
    label: PRIORITY_LABEL[priority],
    icon: <PriorityGlyph priority={priority} className={styles.glyph} />,
  }))

export function UnassignedMark({ className }: { className?: string }) {
  return (
    <span className={[styles.unassigned, className].filter(Boolean).join(' ')} aria-hidden="true">
      <Icon icon={UserIcon} size={14} />
    </span>
  )
}

export function peopleOptions(people: Named[], counts?: Record<string, number>): MenuOption[] {
  return [
    { value: NONE, label: 'Unassigned', icon: <UnassignedMark className={styles.menuAvatar} />, count: counts?.[NONE] },
    ...people.map((person) => ({
      value: person.id,
      label: person.name,
      icon: <Avatar name={person.name} size="sm" className={styles.menuAvatar} />,
      count: counts?.[person.id],
    })),
  ]
}

/* Row pickers: just the value's glyph in a square button. The name is read out and shown in a tooltip-like title. */

export function StatusPicker({ value, onChange }: { value: IssueStatus; onChange: (value: IssueStatus) => void }) {
  const label = ISSUE_STATUS_LABEL[value]
  return (
    <PickMenu
      label="Status"
      options={statusOptions()}
      value={value}
      onChange={(next) => next !== value && onChange(next as IssueStatus)}
      trigger={
        <button type="button" className={styles.cellButton} aria-label={`Status: ${label}. Change status`} title={label}>
          <StatusGlyph status={value} className={styles.glyph} />
        </button>
      }
    />
  )
}

export function PriorityPicker({ value, onChange }: { value: IssuePriority; onChange: (value: IssuePriority) => void }) {
  const label = PRIORITY_LABEL[value]
  return (
    <PickMenu
      label="Priority"
      options={priorityOptions()}
      value={value}
      onChange={(next) => next !== value && onChange(next as IssuePriority)}
      trigger={
        <button
          type="button"
          className={styles.cellButton}
          aria-label={`Priority: ${label}. Change priority`}
          title={label}
        >
          <PriorityGlyph priority={value} className={styles.glyph} />
        </button>
      }
    />
  )
}

export function AssigneePicker({ value, onChange }: { value: Named | null; onChange: (value: Named | null) => void }) {
  const members = useQuery(membersQuery).data ?? []
  // Keep the current assignee listed (and ticked) even if the member list has not loaded yet.
  const people = value && !members.some((member) => member.id === value.id) ? [value, ...members] : members
  const name = value?.name ?? 'Unassigned'
  return (
    <PickMenu
      label="Assignee"
      align="end"
      options={peopleOptions(people)}
      value={value?.id ?? NONE}
      onChange={(id) => {
        if (id === (value?.id ?? NONE)) return
        const person = people.find((member) => member.id === id)
        onChange(person ? { id: person.id, name: person.name } : null)
      }}
      trigger={
        <button
          type="button"
          className={`${styles.cellButton} ${styles.assigneeButton}`}
          aria-label={`Assignee: ${name}. Change assignee`}
          title={name}
        >
          {value ? <Avatar name={value.name} size="sm" className={styles.rowAvatar} /> : <UnassignedMark />}
        </button>
      }
    />
  )
}

/** A toolbar filter: names its property, and turns into the navy selected pill with a count once it narrows the list. */
export function FilterButton({ label, active, ...props }: { label: string; active: number } & ComponentProps<'button'>) {
  return (
    <button
      type="button"
      {...props}
      className={styles.filterButton}
      data-active={active > 0 || undefined}
      aria-label={active > 0 ? `${label}, ${active} selected` : label}
    >
      <span>{label}</span>
      {active > 0 && <span className={styles.filterCount}>{active}</span>}
      <Icon icon={ArrowDown01Icon} size={14} className={styles.filterChevron} />
    </button>
  )
}
