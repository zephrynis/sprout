import { Calendar03Icon, Folder01Icon, Tag01Icon, UserIcon } from '@hugeicons/core-free-icons'
import type { ReactNode } from 'react'
import { Icon } from '@/components/ui/lib/icons'
import { NONE, type MenuOption } from '@/components/ui/option-menu'
import type { IssuePatch } from '@/lib/api/client'
import { formatDeadline, shiftMonths, toISODate } from '@/lib/dates'
import { useSession } from '@/lib/session'
import { useLabels, usePeopleOf, useProjects, useStatuses } from '@/lib/sync'
import type { Issue, IssuePriority, Named } from '@/lib/types'
import { PriorityGlyph, StatusGlyph } from './issue-meta'
import { peopleOptions, priorityOptions, projectOptions, statusOptions } from './issue-pickers'

export const ISSUE_FIELDS = ['status', 'priority', 'assignee', 'labels', 'project', 'deadline'] as const
/** What can be changed about issues from a list. Each is also the name of its shortcut. */
export type IssueField = (typeof ISSUE_FIELDS)[number]

export interface FieldMenu {
  /** In a sentence: "the status of ENG-1". */
  name: string
  icon: ReactNode
  options: MenuOption[]
  numbersFrom?: 0 | 1
  isMulti?: boolean
  valuesOf: (issue: Issue) => string[]
  /** What picking a value changes. For several values, `isOn` says whether it is added or taken away. */
  patch: (issue: Issue, value: string, isOn: boolean) => IssuePatch
}

function deadlineOptions(): MenuOption[] {
  const today = new Date()
  const inDays = (days: number) => new Date(today.getFullYear(), today.getMonth(), today.getDate() + days)
  const days: [string, Date][] = [
    ['Today', today],
    ['Tomorrow', inDays(1)],
    // Friday, or the next one on a weekend.
    ['End of this week', inDays((12 - today.getDay()) % 7)],
    ['Next Monday', inDays(((8 - today.getDay()) % 7) || 7)],
    ['In two weeks', inDays(14)],
    ['In a month', shiftMonths(today, 1)],
  ]
  const seen = new Set<string>()
  return [
    { value: NONE, label: 'No deadline' },
    ...days.flatMap(([label, day]) => {
      const value = toISODate(day)
      if (seen.has(value)) return []
      seen.add(value)
      return [{ value, label, note: formatDeadline(value) }]
    }),
  ]
}

/** Everyone who can be given an issue in all of these teams, with you first. */
export function usePeople(teamIds: string[]): Named[] {
  const myId = useSession()?.user.id
  const members = usePeopleOf(teamIds) ?? []
  return [...members.filter(({ id }) => id === myId), ...members.filter(({ id }) => id !== myId)]
}

/** The menu for each field, with what there is to pick from for issues of these teams. */
export function useIssueFields(teamIds: string[]): Record<IssueField, FieldMenu> {
  const people = usePeople(teamIds)
  const labels = useLabels() ?? []
  const projects = useProjects() ?? []
  const statuses = useStatuses() ?? []

  return {
    status: {
      name: 'status',
      icon: <StatusGlyph status="todo" />,
      options: statusOptions(statuses),
      numbersFrom: 1,
      valuesOf: (issue) => [issue.statusId],
      patch: (_issue, value) => ({ statusId: value }),
    },
    priority: {
      name: 'priority',
      icon: <PriorityGlyph priority="high" />,
      options: priorityOptions(),
      numbersFrom: 0,
      valuesOf: (issue) => [issue.priority],
      patch: (_issue, value) => ({ priority: value as IssuePriority }),
    },
    assignee: {
      name: 'assignee',
      icon: <Icon icon={UserIcon} />,
      options: peopleOptions(people),
      numbersFrom: 0,
      valuesOf: (issue) => [issue.assignee?.id ?? NONE],
      patch: (_issue, value) => {
        const person = people.find(({ id }) => id === value)
        return { assignee: person ? { id: person.id, name: person.name } : null }
      },
    },
    labels: {
      name: 'labels',
      icon: <Icon icon={Tag01Icon} />,
      options: labels.map(({ id, name }) => ({ value: id, label: name })),
      isMulti: true,
      valuesOf: (issue) => issue.labels.map(({ id }) => id),
      patch: (issue, value, isOn) => {
        const others = issue.labels.filter(({ id }) => id !== value)
        const label = labels.find(({ id }) => id === value)
        return { labels: isOn && label ? [...others, { id: label.id, name: label.name }] : others }
      },
    },
    project: {
      name: 'project',
      icon: <Icon icon={Folder01Icon} />,
      options: projectOptions(projects),
      valuesOf: (issue) => [issue.project?.id ?? NONE],
      patch: (_issue, value) => {
        const project = projects.find(({ id }) => id === value)
        return { project: project ? { id: project.id, name: project.name } : null }
      },
    },
    deadline: {
      name: 'deadline',
      icon: <Icon icon={Calendar03Icon} />,
      options: deadlineOptions(),
      valuesOf: (issue) => [issue.deadline ?? NONE],
      patch: (_issue, value) => ({ deadline: value === NONE ? null : value }),
    },
  }
}
