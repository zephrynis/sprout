import {
  AlertCircleIcon,
  KanbanIcon,
  LeftToRightListBulletIcon,
  Menu01Icon,
  PlusSignIcon,
  Search01Icon,
  Task01Icon,
} from '@hugeicons/core-free-icons'
import { useQuery } from '@tanstack/react-query'
import { useEffect, useMemo, useRef, useState } from 'react'
import { Button } from '@/components/ui/button/button'
import { EmptyState } from '@/components/ui/empty-state/empty-state'
import { Icon } from '@/components/ui/lib/icons'
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group/toggle-group'
import { Tooltip } from '@/components/ui/tooltip/tooltip'
import type { IssuePatch, Team } from '@/lib/api/client'
import { issuesQuery, useUpdateListedIssue } from '@/lib/api/queries'
import type { IssueStatus } from '@/lib/types'
import { CreateIssueDialog } from './create-issue-dialog'
import { IssueBoard, IssueBoardLoading } from './issue-board'
import { IssueToolbar, useIssueFiltersInAddress } from './issue-filters'
import { IssueList, IssueListLoading } from './issue-list'
import type { IssueSearch } from './issue-search'
import styles from './issues-page.module.css'

const names = new Intl.ListFormat('en', { type: 'conjunction' })

/** Every issue in the workspace, or in one team, as a list or a board, with search, filters and sorting. */
export function IssuesPage({
  search,
  onSearch,
  onOpenNavigation,
  team,
}: {
  search: IssueSearch
  /** Changes part of the address. */
  onSearch: (change: IssueSearch) => void
  onOpenNavigation?: () => void
  team?: Team
}) {
  const issues = useQuery(issuesQuery(team?.id))
  const [creating, setCreating] = useState<{ status?: IssueStatus } | null>(null)
  const searchRef = useRef<HTMLInputElement>(null)
  const { mutateAsync: updateIssue } = useUpdateListedIssue()
  /** The issues with a change on the board that could not be saved, and that no newer change has replaced. */
  const [failed, setFailed] = useState<string[]>([])
  /** The newest change to each field of each issue. */
  const newest = useRef(new Map<string, IssuePatch>())

  // Kept here, not in the board, which goes away when a change leaves no issue that matches the filters. Each change
  // has its own promise, as the mutation itself only tells about the latest one.
  function change(key: string, patch: IssuePatch) {
    const others = (keys: string[]) => keys.filter((other) => other !== key)
    const fields = Object.keys(patch).map((field) => `${key} ${field}`)
    for (const field of fields) newest.current.set(field, patch)
    setFailed(others)
    updateIssue({ key, patch }).catch(() => {
      // A failure matters only if it is seen: not if the same field was changed again in the meantime.
      if (fields.some((field) => newest.current.get(field) === patch)) setFailed((keys) => [...others(keys), key])
    })
  }

  // "/" jumps to search, as on Projects.
  useEffect(() => {
    function onKey(event: KeyboardEvent) {
      const target = event.target as HTMLElement | null
      if (event.key !== '/' || event.metaKey || event.ctrlKey || event.altKey) return
      if (target?.closest('input, textarea, [contenteditable="true"], [role="menu"], [role="dialog"]')) return
      event.preventDefault()
      searchRef.current?.focus()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])

  const all = useMemo(() => issues.data ?? [], [issues.data])
  const filters = useIssueFiltersInAddress(all, search, onSearch)

  const board = search.view === 'board'

  const newIssue = (
    <>
      <Button size="sm" data-primary="" className={styles.newWide} onClick={() => setCreating({})}>
        <Icon icon={PlusSignIcon} size={16} />
        New issue
      </Button>
      <Tooltip content="New issue">
        <Button
          size="sm"
          iconOnly
          data-primary=""
          className={styles.newCompact}
          aria-label="New issue"
          onClick={() => setCreating({})}
        >
          <Icon icon={PlusSignIcon} size={16} />
        </Button>
      </Tooltip>
    </>
  )

  let body
  if (issues.isPending) {
    body = board ? <IssueBoardLoading /> : <IssueListLoading />
  } else if (issues.isError) {
    body = (
      <EmptyState
        className={styles.state}
        icon={<Icon icon={AlertCircleIcon} size={20} />}
        title="Issues could not be loaded"
        description="Check your connection, then try again."
        action={
          <Button size="sm" variant="secondary" onClick={() => void issues.refetch()}>
            Try again
          </Button>
        }
      />
    )
  } else if (all.length === 0) {
    body = (
      <EmptyState
        className={styles.state}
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
        className={styles.state}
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
  } else if (board) {
    body = (
      <IssueBoard
        issues={filters.visible}
        sort={filters.sorting?.sort}
        statuses={filters.filters.statuses}
        onChange={change}
        onCreate={(status) => setCreating({ status })}
      />
    )
  } else {
    body = <IssueList issues={filters.visible} sort={filters.sorting?.sort} onCreate={(status) => setCreating({ status })} />
  }

  return (
    <div className={styles.page}>
      <header className={styles.header}>
        <div className={styles.titleRow}>
          {onOpenNavigation && (
            <Button
              variant="ghost"
              size="sm"
              iconOnly
              className={styles.menuButton}
              aria-label="Open navigation"
              onClick={onOpenNavigation}
            >
              <Icon icon={Menu01Icon} size={18} />
            </Button>
          )}
          <h1 className={styles.title}>Issues</h1>
          {issues.isSuccess && (
            <span className={styles.titleCount} aria-live="polite">
              {filters.narrowed ? `${filters.visible.length} of ${all.length}` : all.length}
            </span>
          )}
        </div>
        <div className={styles.actions}>
          <ToggleGroup
            label="Layout"
            size="sm"
            value={board ? 'board' : 'list'}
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
          {newIssue}
        </div>
      </header>

      <IssueToolbar issues={all} state={filters} searchLabel="Search issues" searchRef={searchRef} />

      {failed.length > 0 && (
        <p role="alert" className={styles.problem}>
          {names.format(failed)} could not be changed. Check your connection, then try again.
        </p>
      )}

      <div className={styles.content}>{body}</div>

      <CreateIssueDialog
        initialTeamId={team?.id}
        open={creating !== null}
        status={creating?.status}
        onOpenChange={(open) => !open && setCreating(null)}
      />
    </div>
  )
}
