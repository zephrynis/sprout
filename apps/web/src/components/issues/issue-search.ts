import { NONE } from '@/components/ui/option-menu'
import { ISSUE_SORTS, type IssueSort } from './issue-meta'

/** Each list holds the values to keep; an empty list means "any". */
export interface Filters {
  /** Status ids. A category stands for every status in it, which is what addresses held before workspaces had their own. */
  statuses: string[]
  /** User ids, or NONE for unassigned. */
  assignees: string[]
  /** Label ids; an issue matches if it has at least one. */
  labels: string[]
}
export const NO_FILTERS: Filters = { statuses: [], assignees: [], labels: [] }

/**
 * What the address of an issue list holds, e.g. `?q=login&status=todo,<id>&sort=deadline`.
 * Lists are joined with commas. Anything at its default is left out.
 */
export interface IssueSearch {
  q?: string
  status?: string
  assignee?: string
  label?: string
  sort?: IssueSort
  /** Left out for the list. */
  view?: 'board'
}
export const ISSUE_SEARCH_KEYS = ['q', 'status', 'assignee', 'label', 'sort', 'view'] as const satisfies (keyof IssueSearch)[]

const DEFAULT_SORT: IssueSort = 'priority'
/** "Unassigned" in the address. */
const UNASSIGNED = 'none'

/** The router reads `?q=42` as a number, so anything simple counts as text. */
const text = (value: unknown) =>
  typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean' ? String(value).trim() : ''
const list = (value: unknown) => [...new Set(text(value).split(',').map((one) => one.trim()).filter(Boolean))]

/** Keeps what makes sense in an address someone may have typed or shortened, and drops the rest. */
export function readIssueSearch(search: Record<string, unknown>): IssueSearch {
  const q = text(search.q)
  const status = list(search.status).join(',')
  const assignee = list(search.assignee).join(',')
  const label = list(search.label).join(',')
  const sort = ISSUE_SORTS.find((one) => one === search.sort)
  return {
    ...(q && { q }),
    ...(status && { status }),
    ...(assignee && { assignee }),
    ...(label && { label }),
    ...(sort && sort !== DEFAULT_SORT && { sort }),
    ...(search.view === 'board' && { view: 'board' }),
  }
}

/** Applies a change to an address. Always in the same order, so the same choices give the same address. */
export function changeIssueSearch(current: IssueSearch, change: IssueSearch): IssueSearch {
  return Object.fromEntries(ISSUE_SEARCH_KEYS.map((key) => [key, key in change ? change[key] : current[key]]))
}

export function filtersFrom(search: IssueSearch): Filters {
  return {
    statuses: list(search.status),
    assignees: list(search.assignee).map((id) => (id === UNASSIGNED ? NONE : id)),
    labels: list(search.label),
  }
}

export const sortFrom = (search: IssueSearch): IssueSort => search.sort ?? DEFAULT_SORT

/** The address for a change of filters. What is cleared is present as undefined, so it replaces what was there. */
export function filtersToSearch({ statuses, assignees, labels }: Partial<Filters>): IssueSearch {
  return {
    ...(statuses && { status: statuses.join(',') || undefined }),
    ...(assignees && { assignee: assignees.map((id) => (id === NONE ? UNASSIGNED : id)).join(',') || undefined }),
    ...(labels && { label: labels.join(',') || undefined }),
  }
}

export const sortToSearch = (sort: IssueSort): IssueSearch => ({ sort: sort === DEFAULT_SORT ? undefined : sort })
