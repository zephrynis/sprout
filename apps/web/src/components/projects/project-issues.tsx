import { AlertCircleIcon, PlusSignIcon, Search01Icon, Task01Icon } from '@hugeicons/core-free-icons'
import { useQuery } from '@tanstack/react-query'
import { useMemo } from 'react'
import { IssueToolbar, useIssueFilters } from '@/components/issues/issue-filters'
import { IssueList, IssueListLoading } from '@/components/issues/issue-list'
import { Button } from '@/components/ui/button/button'
import { EmptyState } from '@/components/ui/empty-state/empty-state'
import { Icon } from '@/components/ui/lib/icons'
import { issuesQuery } from '@/lib/api/queries'
import type { IssueStatus } from '@/lib/types'
import styles from './project-issues.module.css'

/** The project's issues, with the same rows, groups, search and filters as the Issues page. */
export function ProjectIssues({ projectId, onCreate }: { projectId: string; onCreate: (status?: IssueStatus) => void }) {
  const issues = useQuery(issuesQuery(undefined, projectId))
  const all = useMemo(() => issues.data ?? [], [issues.data])
  const filters = useIssueFilters(all)

  let body
  if (issues.isPending) {
    body = <IssueListLoading groups={[4]} />
  } else if (issues.isError) {
    body = (
      <EmptyState
        className={styles.sectionState}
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
        className={styles.sectionState}
        icon={<Icon icon={Task01Icon} size={20} />}
        title="No issues in this project yet"
        description="Create one here, or set this project on an existing issue."
        action={
          <Button size="sm" data-primary="" onClick={() => onCreate()}>
            <Icon icon={PlusSignIcon} size={16} />
            New issue
          </Button>
        }
      />
    )
  } else if (filters.visible.length === 0) {
    body = (
      <EmptyState
        className={styles.sectionState}
        icon={<Icon icon={Search01Icon} size={20} />}
        title="No issues match"
        description={filters.query.trim() ? `Nothing in this project matches “${filters.query.trim()}” with these filters.` : 'Try fewer filters.'}
        action={
          <Button size="sm" variant="secondary" onClick={filters.clearAll}>
            Clear search and filters
          </Button>
        }
      />
    )
  } else {
    body = <IssueList issues={filters.visible} heading="h3" onCreate={onCreate} />
  }

  return (
    <section className={styles.issues} aria-labelledby="project-issues">
      <div className={styles.issuesHead}>
        <h2 id="project-issues" className={styles.sectionTitle}>
          Issues
        </h2>
        {issues.isSuccess && (
          <span className={styles.sectionCount} aria-live="polite">
            {filters.narrowed ? `${filters.visible.length} of ${all.length}` : all.length}
          </span>
        )}
      </div>
      {issues.isSuccess && all.length > 0 && (
        <IssueToolbar
          issues={all}
          state={filters}
          searchLabel="Search this project's issues"
          usedLabelsOnly
          className={styles.toolbar}
        />
      )}
      {body}
    </section>
  )
}
