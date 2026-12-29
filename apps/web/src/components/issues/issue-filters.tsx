import { ArrowDown01Icon, Cancel01Icon, Sorting01Icon } from '@hugeicons/core-free-icons'
import { useEffect, useMemo, useRef, useState, type Ref } from 'react'
import { FilterButton } from '@/components/ui/filter-button'
import { Icon } from '@/components/ui/lib/icons'
import { MultiMenu, NONE, PickMenu } from '@/components/ui/option-menu'
import { SearchField } from '@/components/ui/search-field/search-field'
import { runShortcut } from '@/lib/shortcuts'
import { useLabels, useMembers, useStatuses } from '@/lib/sync'
import type { ListedIssue } from '@/lib/types'
import styles from './issue-filters.module.css'
import { ISSUE_SORTS, ISSUE_SORT_LABEL, countBy, type IssueSort } from './issue-meta'
import { peopleOptions, statusOptions } from './issue-pickers'
import { type Filters, type IssueSearch, NO_FILTERS, filtersFrom, filtersToSearch, sortFrom, sortToSearch } from './issue-search'

/** What a list's toolbar shows and changes, and the issues that pass. */
export interface IssueListState<T extends ListedIssue = ListedIssue> {
  query: string
  setQuery: (query: string) => void
  filters: Filters
  setFilters: (patch: Partial<Filters>) => void
  visible: T[]
  activeCount: number
  /** Whether anything is being left out on purpose. */
  narrowed: boolean
  clearFilters: () => void
  clearAll: () => void
  /** Only for lists that can be sorted. */
  sorting?: { sort: IssueSort; setSort: (sort: IssueSort) => void }
}

function narrow<T extends ListedIssue>(issues: T[], query: string, filters: Filters) {
  const needle = query.trim().toLowerCase()
  const visible = issues.filter(
    (issue) =>
      (!needle || issue.title.toLowerCase().includes(needle) || issue.key.toLowerCase().includes(needle)) &&
      (filters.statuses.length === 0 || filters.statuses.includes(issue.statusId) || filters.statuses.includes(issue.status)) &&
      (filters.assignees.length === 0 || filters.assignees.includes(issue.assignee?.id ?? NONE)) &&
      (filters.labels.length === 0 || issue.labels.some((label) => filters.labels.includes(label.id))),
  )
  const activeCount = filters.statuses.length + filters.assignees.length + filters.labels.length
  return { visible, activeCount, narrowed: needle !== '' || activeCount > 0 }
}

/** Search and filter state for a list of issues that is only part of a page. */
export function useIssueFilters<T extends ListedIssue>(issues: T[]): IssueListState<T> {
  const [query, setQuery] = useState('')
  const [filters, setFilters] = useState<Filters>(NO_FILTERS)
  return {
    ...narrow(issues, query, filters),
    query,
    setQuery,
    filters,
    setFilters: (patch) => setFilters((current) => ({ ...current, ...patch })),
    clearFilters: () => setFilters(NO_FILTERS),
    clearAll: () => {
      setQuery('')
      setFilters(NO_FILTERS)
    },
  }
}

/** Browsers limit how often a page may change its address, so typing is written there once it pauses. */
const TYPING_PAUSE = 250

/** The same, with sorting, kept in the page's address so that it survives a reload and can be shared. */
export function useIssueFiltersInAddress<T extends ListedIssue>(
  issues: T[],
  search: IssueSearch,
  onSearch: (change: IssueSearch) => void,
): IssueListState<T> {
  const inAddress = search.q ?? ''
  const [query, setQuery] = useState(inAddress)
  const written = useRef(inAddress)
  const timer = useRef<number>(undefined)

  // Going back, or following a link to this page, changes the address from outside; the field follows.
  useEffect(() => {
    if (inAddress === written.current) return
    window.clearTimeout(timer.current)
    written.current = inAddress
    setQuery(inAddress)
  }, [inAddress])
  // Leaving the page must not write to the next one's address.
  useEffect(() => () => window.clearTimeout(timer.current), [])

  function write(text: string, others: IssueSearch = {}) {
    window.clearTimeout(timer.current)
    written.current = text.trim()
    onSearch({ ...others, q: written.current || undefined })
  }

  const filters = useMemo(() => filtersFrom(search), [search])
  return {
    ...narrow(issues, query, filters),
    query,
    setQuery: (next) => {
      setQuery(next)
      window.clearTimeout(timer.current)
      timer.current = window.setTimeout(() => write(next), TYPING_PAUSE)
    },
    filters,
    setFilters: (patch) => onSearch(filtersToSearch(patch)),
    clearFilters: () => onSearch(filtersToSearch(NO_FILTERS)),
    clearAll: () => {
      setQuery('')
      write('', filtersToSearch(NO_FILTERS))
    },
    sorting: { sort: sortFrom(search), setSort: (sort) => onSearch(sortToSearch(sort)) },
  }
}

/** How much of a list is left. Says nothing while that is all of it. */
export function ResultCount({ shown, total }: { shown: number; total: number }) {
  return (
    <span className={styles.resultCount} aria-live="polite">
      {shown < total && `${shown} of ${total}`}
    </span>
  )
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
  issues: ListedIssue[]
  state: IssueListState
  searchLabel: string
  searchRef?: Ref<HTMLInputElement>
  /** Offers only labels that some issue in the list has. */
  usedLabelsOnly?: boolean
  className?: string
}) {
  const members = useMembers() ?? []
  const labels = useLabels() ?? []
  const statuses = useStatuses() ?? []
  const statusCounts = useMemo(() => countBy(issues, (issue) => [issue.statusId]), [issues])
  const assigneeCounts = useMemo(() => countBy(issues, (issue) => [issue.assignee?.id ?? NONE]), [issues])
  const labelCounts = useMemo(() => countBy(issues, (issue) => issue.labels.map((label) => label.id)), [issues])
  const { filters, setFilters: set, sorting } = state

  return (
    <div className={[styles.toolbar, className].filter(Boolean).join(' ')}>
      <div className={styles.search}>
        <SearchField
          ref={searchRef}
          label={searchLabel}
          placeholder="Search issues"
          value={state.query}
          onValueChange={state.setQuery}
          onKeyDown={(event) => {
            if ((event.key !== 'ArrowDown' && event.key !== 'Enter') || event.nativeEvent.isComposing) return
            event.preventDefault()
            event.currentTarget.blur()
            runShortcut('next')
          }}
        />
      </div>
      <div className={styles.filters} role="group" aria-label="Filters">
        <MultiMenu
          label="Status"
          options={statusOptions(statuses, statusCounts)}
          value={statuses.filter(({ id, category }) => filters.statuses.includes(id) || filters.statuses.includes(category)).map(({ id }) => id)}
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
        <ResultCount shown={state.visible.length} total={issues.length} />
      </div>
      {sorting && (
        <PickMenu
          label="Sort by"
          align="end"
          options={ISSUE_SORTS.map((value) => ({ value, label: ISSUE_SORT_LABEL[value] }))}
          value={sorting.sort}
          onChange={(value) => sorting.setSort(value as IssueSort)}
          trigger={
            <button type="button" className={styles.sort} aria-label={`Sort by, ${ISSUE_SORT_LABEL[sorting.sort]}`}>
              <Icon icon={Sorting01Icon} size={16} />
              <span className={styles.sortText}>{ISSUE_SORT_LABEL[sorting.sort]}</span>
              <Icon icon={ArrowDown01Icon} size={14} className={styles.sortChevron} />
            </button>
          }
        />
      )}
    </div>
  )
}
