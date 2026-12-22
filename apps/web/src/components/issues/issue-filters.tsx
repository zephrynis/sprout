import { Cancel01Icon } from '@hugeicons/core-free-icons'
import { useQuery } from '@tanstack/react-query'
import { useMemo, useState, type Ref } from 'react'
import { FilterButton } from '@/components/ui/filter-button'
import { Icon } from '@/components/ui/lib/icons'
import { MultiMenu, NONE } from '@/components/ui/option-menu'
import { SearchField } from '@/components/ui/search-field/search-field'
import { labelsQuery, membersQuery } from '@/lib/api/queries'
import type { Issue } from '@/lib/types'
import styles from './issue-filters.module.css'
import { countBy } from './issue-meta'
import { peopleOptions, statusOptions } from './issue-pickers'

/** Each list holds the values to keep; an empty list means "any". */
interface Filters {
  statuses: string[]
  /** User ids, or NONE for unassigned. */
  assignees: string[]
  /** Label ids; an issue matches if it has at least one. */
  labels: string[]
}
const NO_FILTERS: Filters = { statuses: [], assignees: [], labels: [] }

/** Search and filter state for a list of issues, and the issues that pass. */
export function useIssueFilters(issues: Issue[]) {
  const [query, setQuery] = useState('')
  const [filters, setFilters] = useState<Filters>(NO_FILTERS)
  const needle = query.trim().toLowerCase()
  const visible = issues.filter(
    (issue) =>
      (!needle || issue.title.toLowerCase().includes(needle) || issue.key.toLowerCase().includes(needle)) &&
      (filters.statuses.length === 0 || filters.statuses.includes(issue.status)) &&
      (filters.assignees.length === 0 || filters.assignees.includes(issue.assignee?.id ?? NONE)) &&
      (filters.labels.length === 0 || issue.labels.some((label) => filters.labels.includes(label.id))),
  )
  const activeCount = filters.statuses.length + filters.assignees.length + filters.labels.length
  return {
    query,
    setQuery,
    filters,
    setFilters,
    visible,
    activeCount,
    /** Whether anything is being left out on purpose. */
    narrowed: needle !== '' || activeCount > 0,
    clearFilters: () => setFilters(NO_FILTERS),
    clearAll: () => {
      setQuery('')
      setFilters(NO_FILTERS)
    },
  }
}

export function IssueToolbar({
  issues,
  state,
  searchLabel,
  searchRef,
  usedLabelsOnly = false,
  className,
}: {
  /** Every issue in the list, for the counts beside each option. */
  issues: Issue[]
  state: ReturnType<typeof useIssueFilters>
  searchLabel: string
  searchRef?: Ref<HTMLInputElement>
  /** Offers only labels that some issue in the list has. */
  usedLabelsOnly?: boolean
  className?: string
}) {
  const members = useQuery(membersQuery).data ?? []
  const labels = useQuery(labelsQuery).data ?? []
  const statusCounts = useMemo(() => countBy(issues, (issue) => [issue.status]), [issues])
  const assigneeCounts = useMemo(() => countBy(issues, (issue) => [issue.assignee?.id ?? NONE]), [issues])
  const labelCounts = useMemo(() => countBy(issues, (issue) => issue.labels.map((label) => label.id)), [issues])
  const { filters } = state
  const set = (patch: Partial<Filters>) => state.setFilters((current) => ({ ...current, ...patch }))

  return (
    <div className={[styles.toolbar, className].filter(Boolean).join(' ')}>
      <div className={styles.search}>
        <SearchField
          ref={searchRef}
          label={searchLabel}
          placeholder="Search issues"
          value={state.query}
          onValueChange={state.setQuery}
        />
      </div>
      <div className={styles.filters} role="group" aria-label="Filters">
        <MultiMenu
          label="Status"
          options={statusOptions(statusCounts)}
          value={filters.statuses}
          onChange={(statuses) => set({ statuses })}
          trigger={<FilterButton label="Status" active={filters.statuses.length} />}
        />
        <MultiMenu
          label="Assignee"
          options={peopleOptions(members, assigneeCounts)}
          value={filters.assignees}
          onChange={(assignees) => set({ assignees })}
          trigger={<FilterButton label="Assignee" active={filters.assignees.length} />}
        />
        <MultiMenu
          label="Labels"
          options={labels
            .filter((label) => !usedLabelsOnly || labelCounts[label.id])
            .map((label) => ({ value: label.id, label: label.name, count: labelCounts[label.id] }))}
          value={filters.labels}
          onChange={(ids) => set({ labels: ids })}
          empty={usedLabelsOnly ? 'No labels on these issues' : 'No labels yet'}
          trigger={<FilterButton label="Labels" active={filters.labels.length} />}
        />
        {state.activeCount > 0 && (
          <button type="button" className={styles.clearFilters} aria-label="Clear filters" onClick={state.clearFilters}>
            <span className={styles.clearText}>Clear</span>
            <Icon icon={Cancel01Icon} size={16} className={styles.clearIcon} />
          </button>
        )}
      </div>
    </div>
  )
}
