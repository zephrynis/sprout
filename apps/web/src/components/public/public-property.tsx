import { Calendar03Icon } from '@hugeicons/core-free-icons'
import type { ReactNode } from 'react'
import { UnassignedMark } from '@/components/issues/issue-pickers'
import { Avatar } from '@/components/ui/avatar/avatar'
import { Icon } from '@/components/ui/lib/icons'
import { Property } from '@/components/ui/property'
import styles from '@/components/ui/property.module.css'
import { formatFullDeadline } from '@/lib/dates'
import type { Person } from '@/lib/types'

/** A property that is only shown. */
export function PublicProperty({ label, icon, isEmpty, children }: { label: string; icon?: ReactNode; isEmpty?: boolean; children: ReactNode }) {
  return (
    <Property label={label}>
      <span className={styles.static}>
        {icon}
        <span className={styles.text} data-muted={isEmpty || undefined}>
          {children}
        </span>
      </span>
    </Property>
  )
}

export function PublicPerson({ label, person, nobody }: { label: string; person: Person | null; nobody: string }) {
  return (
    <PublicProperty
      label={label}
      icon={
        person ? <Avatar name={person.name} size="sm" className={styles.avatar} /> : <UnassignedMark className={styles.unassigned} />
      }
      isEmpty={!person}
    >
      {person?.name ?? nobody}
    </PublicProperty>
  )
}

export function PublicDate({ label, date, isOverdue, none }: { label: string; date: string | null; isOverdue: boolean; none: string }) {
  return (
    <PublicProperty label={label} icon={<Icon icon={Calendar03Icon} size={16} className={styles.icon} />} isEmpty={!date}>
      {date ? `${isOverdue ? 'Overdue · ' : ''}${formatFullDeadline(date)}` : none}
    </PublicProperty>
  )
}
