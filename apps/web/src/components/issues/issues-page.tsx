import { IconChevronRight, IconCircleDotFilled, IconPlus, IconSearch } from '@tabler/icons-react'
import { useQuery } from '@tanstack/react-query'
import { EmptyState, ErrorState, PageHeader } from '@/components/states'
import { TeamIcon } from '@/components/team-icon'
import { Button } from '@/components/ui/button'
import { issuesQuery, teamsQuery } from '@/lib/api/queries'
import type { IssueStatus } from '@/lib/inbox-data'
import { useUI } from '@/stores/ui'
import {
  IssueFilterMenu,
  NO_FILTERS,
  activeFilterCount,
  filterIssues,
  useIssueFilters,
} from './issue-filters'
import { IssueList, IssueListSkeleton } from './issue-list'

/** A list of issues with search, filters and a New issue button: one team's, or the whole workspace's. */
export function IssuesPage({ teamId }: { teamId?: string }) {
  const team = useQuery(teamsQuery).data?.find((candidate) => candidate.id === teamId)
  const issues = useQuery(issuesQuery(teamId))
  const openCreateIssue = useUI((state) => state.openCreateIssue)
  const [filters, setFilters] = useIssueFilters()

  const create = (status?: IssueStatus) => openCreateIssue({ teamId, status })
  const visible = filterIssues(issues.data ?? [], filters)
  const narrowed = filters.text.trim() !== '' || activeFilterCount(filters) > 0

  return (
    <>
      <PageHeader>
        <h1 className="flex min-w-0 items-center gap-1.5">
          {team && (
            <>
              <TeamIcon team={team} />
              <span className="truncate text-muted-foreground">{team.name}</span>
              <IconChevronRight aria-hidden="true" className="size-3.5 shrink-0 text-muted-foreground" />
            </>
          )}
          <span className="font-medium">{teamId ? 'Issues' : 'All issues'}</span>
        </h1>
        {issues.isSuccess && (
          <span className="text-muted-foreground tabular-nums">{visible.length}</span>
        )}
        <div className="ml-auto flex items-center gap-2">
          <label className="flex h-7 items-center gap-1.5 rounded-md border px-2 text-muted-foreground focus-within:border-ring max-sm:hidden">
            <IconSearch aria-hidden="true" className="size-3.5" />
            <input
              value={filters.text}
              onChange={(event) => setFilters({ ...filters, text: event.target.value })}
              placeholder="Search issues"
              aria-label="Search issues"
              className="w-40 bg-transparent text-foreground outline-none placeholder:text-muted-foreground"
            />
          </label>
          <IssueFilterMenu filters={filters} onChange={setFilters} />
          <Button size="sm" onClick={() => create()}>
            <IconPlus />
            <span className="max-sm:hidden">New issue</span>
          </Button>
        </div>
      </PageHeader>

      {issues.isPending ? (
        <IssueListSkeleton />
      ) : issues.isError ? (
        <ErrorState title="Issues could not be loaded" onRetry={() => issues.refetch()} />
      ) : issues.data.length === 0 ? (
        <EmptyState
          icon={IconCircleDotFilled}
          title="No issues yet"
          description={
            team
              ? `Issues are how ${team.name} tracks its work. Create the first one to get started.`
              : 'Issues from every team appear here. Create the first one to get started.'
          }
          action={
            <Button size="sm" onClick={() => create()}>
              <IconPlus />
              New issue
            </Button>
          }
        />
      ) : visible.length === 0 ? (
        <EmptyState
          title="No issues match"
          description={narrowed ? 'Try a different search or fewer filters.' : undefined}
          action={
            <Button variant="outline" size="sm" onClick={() => setFilters(NO_FILTERS)}>
              Clear search and filters
            </Button>
          }
        />
      ) : (
        <IssueList issues={visible} onCreate={create} />
      )}
    </>
  )
}
