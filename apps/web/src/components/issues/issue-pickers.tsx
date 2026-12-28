import { UserIcon } from '@hugeicons/core-free-icons'
import { useQuery } from '@tanstack/react-query'
import { Avatar } from '@/components/ui/avatar/avatar'
import { Icon } from '@/components/ui/lib/icons'
import { NONE, PickMenu, type MenuOption } from '@/components/ui/option-menu'
import menuStyles from '@/components/ui/option-menu.module.css'
import { membersQuery } from '@/lib/api/queries'
import type { IssuePriority, IssueStatus, Named, Person } from '@/lib/types'
import {
  ISSUE_STATUS_LABEL,
  ISSUE_STATUS_ORDER,
  PRIORITY_LABEL,
  PRIORITY_ORDER,
  PriorityGlyph,
  StatusGlyph,
} from './issue-meta'
import styles from './issue-pickers.module.css'

export const statusOptions = (counts?: Record<string, number>): MenuOption[] =>
  ISSUE_STATUS_ORDER.map((status) => ({
    value: status,
    label: ISSUE_STATUS_LABEL[status],
    icon: <StatusGlyph status={status} />,
    count: counts?.[status],
  }))

export const priorityOptions = (): MenuOption[] =>
  PRIORITY_ORDER.map((priority) => ({
    value: priority,
    label: PRIORITY_LABEL[priority],
    icon: <PriorityGlyph priority={priority} />,
  }))

/** Stands in for the avatar where nobody is chosen. */
export function UnassignedMark({ className }: { className?: string }) {
  return (
    <span className={[styles.unassigned, className].filter(Boolean).join(' ')} aria-hidden="true">
      <Icon icon={UserIcon} size={14} />
    </span>
  )
}

export function peopleOptions(people: Named[], counts?: Record<string, number>): MenuOption[] {
  return [
    { value: NONE, label: 'Unassigned', icon: <UnassignedMark className={menuStyles.avatar} />, count: counts?.[NONE] },
    ...people.map((person) => ({
      value: person.id,
      label: person.name,
      icon: <Avatar name={person.name} size="sm" className={menuStyles.avatar} />,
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
          <StatusGlyph status={value} />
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
          <PriorityGlyph priority={value} />
        </button>
      }
    />
  )
}

export function AssigneePicker({ value, onChange }: { value: Person | null; onChange: (value: Named | null) => void }) {
  const members = useQuery(membersQuery).data ?? []
  // Keep the current assignee listed (and ticked) even if the member list has not loaded yet.
  const people = value?.id && !members.some((member) => member.id === value.id) ? [{ id: value.id, name: value.name }, ...members] : members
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
          {value ? <Avatar name={value.name} size="sm" className={styles.avatar} /> : <UnassignedMark />}
        </button>
      }
    />
  )
}
