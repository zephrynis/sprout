import { KanbanIcon, LeftToRightListBulletIcon, PlusSignIcon, Search01Icon, Task01Icon } from '@hugeicons/core-free-icons'
import { useRef, useState } from 'react'
import { CreateButton } from '@/components/page/create-button'
import { ListContent, ListPage, listState, listToolbar } from '@/components/page/list-page'
import { Button } from '@/components/ui/button/button'
import { EmptyState } from '@/components/ui/empty-state/empty-state'
import { ErrorState } from '@/components/ui/error-state'
import { Icon } from '@/components/ui/lib/icons'
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group/toggle-group'
import { useSearchShortcut } from '@/hooks/use-search-shortcut'
import type { Team } from '@/lib/api/client'
import { type SyncedIssue, useIssues, useSyncStatus } from '@/lib/sync'
import { CreateIssueDialog } from './create-issue-dialog'
import { IssueBoard, IssueBoardLoading } from './issue-board'
import { IssueToolbar, useIssueFiltersInAddress } from './issue-filters'
import { IssueListLoading } from './issue-list'
import type { IssueSearch } from './issue-search'
import { IssueWorkList } from './issue-work-list'
import styles from './issues-page.module.css'

const NO_ISSUES: SyncedIssue[] = []

/** Every issue in the workspace, or in one team, as a list or a board, with search, filters and sorting. */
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
  const issues = useIssues({ teamId: team?.id })
  const { state, retry } = useSyncStatus()
  const [creating, setCreating] = useState<{ statusId?: string } | null>(null)
  const searchRef = useRef<HTMLInputElement>(null)
  useSearchShortcut(searchRef)

  const all = issues ?? NO_ISSUES
  const filters = useIssueFiltersInAddress(all, search, onSearch)

  const isBoard = search.view === 'board'

  let body
  if (!issues && state !== 'failed') {
    body = isBoard ? <IssueBoardLoading /> : <IssueListLoading />
  } else if (!issues) {
    body = <ErrorState className={listState} title="Issues could not be loaded" onRetry={retry} />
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
  } else if (isBoard) {
    body = (
      <IssueBoard
        issues={filters.visible}
        sort={filters.sorting?.sort}
        shownStatuses={filters.filters.statuses}
        onCreate={(statusId) => setCreating({ statusId })}
      />
    )
  } else {
    body = <IssueWorkList issues={filters.visible} sort={filters.sorting?.sort} onCreate={(statusId) => setCreating({ statusId })} />
  }

  return (
    <ListPage
      title="Issues"
      team={team}
      toolbar={<IssueToolbar issues={all} state={filters} searchLabel="Search issues" searchRef={searchRef} className={listToolbar} />}
      actions={
        <>
          <ToggleGroup
            label="Layout"
            size="sm"
            value={isBoard ? 'board' : 'list'}
            onValueChange={(value) => onSearch({ view: value === 'board' ? 'board' : undefined })}
            className={styles.viewToggle}
          >
            <ToggleGroupItem value="list" label="List">
              <Icon icon={LeftToRightListBulletIcon} size={16} />
            </ToggleGroupItem>
            <ToggleGroupItem value="board" label="Board">
              <Icon icon={KanbanIcon} size={16} />
            </ToggleGroupItem>
          </ToggleGroup>
          <CreateButton label="New issue" shortcut="create" onClick={() => setCreating({})} />
        </>
      }
    >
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
