import { Folder01Icon, Globe02Icon, UserIcon } from '@hugeicons/core-free-icons'
import { Avatar } from '@/components/ui/avatar/avatar'
import { Icon } from '@/components/ui/lib/icons'
import { NONE, type MenuOption } from '@/components/ui/option-menu'
import menuStyles from '@/components/ui/option-menu.module.css'
import type { Project } from '@/lib/api/client'
import type { Named, WorkspaceStatus } from '@/lib/types'
import {
  PRIORITY_LABEL,
  PRIORITY_ORDER,
  PriorityGlyph,
  StatusGlyph,
} from './issue-meta'
import styles from './issue-pickers.module.css'

export const statusOptions = (statuses: WorkspaceStatus[], counts?: Record<string, number>): MenuOption[] =>
  statuses.map(({ id, name, category }) => ({
    value: id,
    label: name,
    icon: <StatusGlyph status={category} />,
    count: counts?.[id],
  }))

export const priorityOptions = (): MenuOption[] =>
  PRIORITY_ORDER.map((priority) => ({
    value: priority,
    label: PRIORITY_LABEL[priority],
    icon: <PriorityGlyph priority={priority} />,
  }))

/** Given a team, its projects go before the others, and the chosen one before them all. */
export function projectOptions(projects: Project[], team?: Named, chosenId?: string): MenuOption[] {
  const isOwn = (project: Project) => project.teams.some(({ id }) => id === team?.id)
  const chosen = team && projects.find(({ id }) => id === chosenId)
  const rest = projects.filter((project) => project !== chosen)
  const own = rest.filter(isOwn)
  const option = (group?: string) => ({ id, name, publicSince }: Project) => ({
    value: id,
    label: name,
    icon: <Icon icon={publicSince ? Globe02Icon : Folder01Icon} />,
    note: publicSince ? 'Public' : undefined,
    group,
  })
  return [
    { value: NONE, label: 'No project', icon: <Icon icon={Folder01Icon} /> },
    ...(chosen ? [chosen] : []).map(option()),
    ...own.map(option(`Projects of ${team?.name}`)),
    ...rest.filter((project) => !isOwn(project)).map(option(team && 'Other projects')),
  ]
}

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
