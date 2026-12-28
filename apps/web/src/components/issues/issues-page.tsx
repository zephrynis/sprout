import { PlusSignIcon, Search01Icon, Task01Icon } from '@hugeicons/core-free-icons'
import { useQuery } from '@tanstack/react-query'
import { useMemo, useRef, useState } from 'react'
import { CreateButton } from '@/components/page/create-button'
import { ListContent, ListPage, listState } from '@/components/page/list-page'
import { Button } from '@/components/ui/button/button'
import { EmptyState } from '@/components/ui/empty-state/empty-state'
import { ErrorState } from '@/components/ui/error-state'
import { Icon } from '@/components/ui/lib/icons'
import { useSearchShortcut } from '@/hooks/use-search-shortcut'
import type { Team } from '@/lib/api/client'
import { issuesQuery } from '@/lib/api/queries'
import { CreateIssueDialog } from './create-issue-dialog'
import { IssueToolbar, useIssueFiltersInAddress } from './issue-filters'
import { IssueList, IssueListLoading } from './issue-list'
import type { IssueSearch } from './issue-search'

/** Every issue in the workspace, or in one team, grouped by status, with search, filters and sorting. */
export function IssuesPage({
  search,
  onSearch,
  team,
}: {
  search: IssueSearch
  /** Changes part of the address. */
  onSearch: (change: IssueSearch) => void
  team?: Team
}) {
  const issues = useQuery(issuesQuery(team?.id))
  const [creating, setCreating] = useState<{ statusId?: string } | null>(null)
  const searchRef = useRef<HTMLInputElement>(null)
  useSearchShortcut(searchRef)

  const all = useMemo(() => issues.data ?? [], [issues.data])
  const filters = useIssueFiltersInAddress(all, search, onSearch)

  let body
  if (issues.isPending) {
    body = <IssueListLoading />
  } else if (issues.isError) {
    body = <ErrorState className={listState} title="Issues could not be loaded" onRetry={() => void issues.refetch()} />
  } else if (all.length === 0) {
    body = (
      <EmptyState
        className={listState}
        icon={<Icon icon={Task01Icon} size={20} />}
        title={team ? `${team.name} has no issues yet` : 'No issues yet'}
        description={team ? 'Create the first issue for this team.' : 'Issues from every team appear here. Create the first one to get started.'}
        action={
          <Button size="sm" data-primary="" onClick={() => setCreating({})}>
            <Icon icon={PlusSignIcon} size={16} />
            New issue
          </Button>
        }
      />
    )
  } else if (filters.visible.length === 0) {
    body = (
      <EmptyState
        className={listState}
        icon={<Icon icon={Search01Icon} size={20} />}
        title="No issues match"
        description={filters.query.trim() ? `Nothing matches “${filters.query.trim()}” with these filters.` : 'Try fewer filters.'}
        action={
          <Button size="sm" variant="secondary" onClick={filters.clearAll}>
            Clear search and filters
          </Button>
        }
      />
    )
  } else {
    body = <IssueList issues={filters.visible} sort={filters.sorting?.sort} onCreate={(statusId) => setCreating({ statusId })} />
  }

  return (
    <ListPage
      title="Issues"
      team={team}
      count={issues.isSuccess ? (filters.narrowed ? `${filters.visible.length} of ${all.length}` : all.length) : undefined}
      actions={<CreateButton label="New issue" onClick={() => setCreating({})} />}
    >
      <IssueToolbar issues={all} state={filters} searchLabel="Search issues" searchRef={searchRef} />

      <ListContent>{body}</ListContent>

      <CreateIssueDialog
        initialTeamId={team?.id}
        open={creating !== null}
        statusId={creating?.statusId}
        onOpenChange={(open) => !open && setCreating(null)}
      />
    </ListPage>
  )
}
