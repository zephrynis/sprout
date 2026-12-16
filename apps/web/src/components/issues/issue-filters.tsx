import { IconFilterFilled, IconX } from '@tabler/icons-react'
import { useQuery } from '@tanstack/react-query'
import { useState } from 'react'
import { ISSUE_STATUS } from '@/components/inbox/subject-state'
import { Button } from '@/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import { labelsQuery, membersQuery } from '@/lib/api/queries'
import type { Issue, IssueStatus } from '@/lib/inbox-data'
import { cn } from '@/lib/utils'
import { STATUS_ORDER } from './issue-meta'

/** Stands in for "nobody" in the assignee filter. */
export const UNASSIGNED = 'unassigned'

/** Each list holds the values to keep; an empty list means "any". */
export interface IssueFilters {
  text: string
  statuses: IssueStatus[]
  /** User ids, or `UNASSIGNED`. */
  assignees: string[]
  /** Label ids; an issue matches if it has at least one of them. */
  labels: string[]
}

export const NO_FILTERS: IssueFilters = { text: '', statuses: [], assignees: [], labels: [] }

export function filterIssues(issues: Issue[], filters: IssueFilters) {
  const needle = filters.text.trim().toLowerCase()
  return issues.filter(
    (issue) =>
      (!needle ||
        issue.title.toLowerCase().includes(needle) ||
        issue.key.toLowerCase().includes(needle)) &&
      (filters.statuses.length === 0 || filters.statuses.includes(issue.status)) &&
      (filters.assignees.length === 0 ||
        filters.assignees.includes(issue.assignee?.id ?? UNASSIGNED)) &&
      (filters.labels.length === 0 || issue.labels.some((label) => filters.labels.includes(label.id))),
  )
}

/** How many filter groups (not counting the text search) are narrowing the list. */
export const activeFilterCount = (filters: IssueFilters) =>
  [filters.statuses, filters.assignees, filters.labels].filter((list) => list.length > 0).length

export function useIssueFilters() {
  return useState<IssueFilters>(NO_FILTERS)
}

function toggle<T>(list: T[], value: T, on: boolean) {
  return on ? [...list, value] : list.filter((other) => other !== value)
}

/** The "Filter" button and its menu of statuses, assignees and labels. */
export function IssueFilterMenu({
  filters,
  onChange,
}: {
  filters: IssueFilters
  onChange: (filters: IssueFilters) => void
}) {
  const members = useQuery(membersQuery).data ?? []
  const labels = useQuery(labelsQuery).data ?? []
  const active = activeFilterCount(filters)
  // Keep the menu open while ticking several options.
  const stayOpen = (event: Event) => event.preventDefault()

  return (
    <div className="flex items-center">
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button
            variant="outline"
            size="sm"
            className={cn('text-muted-foreground', active > 0 && 'rounded-r-none text-foreground')}
          >
            <IconFilterFilled />
            Filter
            {active > 0 && <span className="tabular-nums">{active}</span>}
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="min-w-44">
          <DropdownMenuSub>
            <DropdownMenuSubTrigger>Status</DropdownMenuSubTrigger>
            <DropdownMenuSubContent className="min-w-44">
              {STATUS_ORDER.map((status) => {
                const meta = ISSUE_STATUS[status]
                return (
                  <DropdownMenuCheckboxItem
                    key={status}
                    checked={filters.statuses.includes(status)}
                    onCheckedChange={(on) =>
                      onChange({ ...filters, statuses: toggle(filters.statuses, status, on) })
                    }
                    onSelect={stayOpen}
                  >
                    <meta.icon className={meta.className} />
                    {meta.label}
                  </DropdownMenuCheckboxItem>
                )
              })}
            </DropdownMenuSubContent>
          </DropdownMenuSub>
          <DropdownMenuSub>
            <DropdownMenuSubTrigger>Assignee</DropdownMenuSubTrigger>
            <DropdownMenuSubContent className="min-w-44">
              {[{ id: UNASSIGNED, name: 'Unassigned' }, ...members].map((member) => (
                <DropdownMenuCheckboxItem
                  key={member.id}
                  checked={filters.assignees.includes(member.id)}
                  onCheckedChange={(on) =>
                    onChange({ ...filters, assignees: toggle(filters.assignees, member.id, on) })
                  }
                  onSelect={stayOpen}
                >
                  {member.name}
                </DropdownMenuCheckboxItem>
              ))}
            </DropdownMenuSubContent>
          </DropdownMenuSub>
          <DropdownMenuSub>
            <DropdownMenuSubTrigger>Label</DropdownMenuSubTrigger>
            <DropdownMenuSubContent className="min-w-44">
              {labels.length === 0 && (
                <p className="px-2 py-1.5 text-sm text-muted-foreground">No labels yet</p>
              )}
              {labels.map((label) => (
                <DropdownMenuCheckboxItem
                  key={label.id}
                  checked={filters.labels.includes(label.id)}
                  onCheckedChange={(on) =>
                    onChange({ ...filters, labels: toggle(filters.labels, label.id, on) })
                  }
                  onSelect={stayOpen}
                >
                  {label.name}
                </DropdownMenuCheckboxItem>
              ))}
            </DropdownMenuSubContent>
          </DropdownMenuSub>
        </DropdownMenuContent>
      </DropdownMenu>
      {active > 0 && (
        <Button
          variant="outline"
          size="icon-sm"
          aria-label="Clear filters"
          onClick={() => onChange({ ...NO_FILTERS, text: filters.text })}
          className="-ml-px rounded-l-none text-muted-foreground"
        >
          <IconX />
        </Button>
      )}
    </div>
  )
}
