import { AnimatePresence, motion } from 'motion/react'
import { rowMotion } from './row-motion'
import { AlertCircleIcon, Cancel01Icon, Menu01Icon, PlusSignIcon, Search01Icon, Task01Icon } from '@hugeicons/core-free-icons'
import { useQuery } from '@tanstack/react-query'
import { Link } from '@tanstack/react-router'
import { useEffect, useMemo, useRef, useState } from 'react'
import { Button } from '@/components/arc-v2/button/button'
import { EmptyState } from '@/components/arc-v2/empty-state/empty-state'
import { Icon } from '@/components/arc-v2/lib/icons'
import { SearchField } from '@/components/arc-v2/search-field/search-field'
import { Tooltip } from '@/components/arc-v2/tooltip/tooltip'
import { compareIssues } from '@/components/issues/issue-meta'
import type { IssuePatch, Team } from '@/lib/api/client'
import { issuesQuery, labelsQuery, membersQuery, useUpdateListedIssue } from '@/lib/api/queries'
import type { Issue, IssueStatus } from '@/lib/inbox-data'
import { formatDeadline } from '@/lib/reference-data'
import { ISSUE_GROUP_ORDER, ISSUE_STATUS_LABEL, StatusGlyph, isOverdue } from './arc-issue-meta'
import {
  AssigneePicker,
  FilterButton,
  MultiMenu,
  NONE,
  PriorityPicker,
  StatusPicker,
  peopleOptions,
  statusOptions,
} from './arc-issue-menus'
import { ArcNewIssueDialog } from './arc-new-issue-dialog'
import styles from './arc-issues.module.css'

/** Each list holds the values to keep; an empty list means "any". Same filters as Sprout's own issue list. */
interface Filters {
  statuses: string[]
  /** User ids, or NONE for unassigned. */
  assignees: string[]
  /** Label ids; an issue matches if it has at least one. */
  labels: string[]
}
const NO_FILTERS: Filters = { statuses: [], assignees: [], labels: [] }

function countBy(issues: Issue[], keyOf: (issue: Issue) => string[]) {
  const counts: Record<string, number> = {}
  for (const issue of issues) for (const key of keyOf(issue)) counts[key] = (counts[key] ?? 0) + 1
  return counts
}

/**
 * At most two labels on a row; the rest are summed up as "+N" with every name in its tooltip.
 * Narrower panels show only the first label (cut short if long) and count the others, so the stylesheet switches
 * between the wide "+N" and the compact one.
 */
function Labels({ labels }: { labels: Issue['labels'] }) {
  if (labels.length === 0) return <span className={styles.labels} />
  const shown = labels.slice(0, 2)
  const rest = labels.length - shown.length
  const names = labels.map((label) => label.name).join(', ')
  return (
    <span className={styles.labels} title={names}>
      {/* Read out whole whatever the width; the chips below are only the visible summary. */}
      <span className={styles.srOnly}>Labels: {names}</span>
      {shown.map((label, index) => (
        <span key={label.id} className={styles.label} data-extra={index > 0 || undefined} aria-hidden="true">
          {label.name}
        </span>
      ))}
      {rest > 0 && (
        <span className={styles.label} data-more="wide" aria-hidden="true">
          +{rest}
        </span>
      )}
      {labels.length > 1 && (
        <span className={styles.label} data-more="compact" aria-hidden="true">
          +{labels.length - 1}
        </span>
      )}
    </span>
  )
}

/** Phones: the first label and a count of the rest, on the line under the title. */
function SublineLabel({ labels }: { labels: Issue['labels'] }) {
  const [first] = labels
  if (!first) return null
  return (
    <span className={styles.sublineLabels} title={labels.map((label) => label.name).join(', ')}>
      <span className={styles.sublineLabel}>{first.name}</span>
      {labels.length > 1 && <span className={styles.sublineMore}>+{labels.length - 1}</span>}
    </span>
  )
}

function IssueRow({ issue }: { issue: Issue }) {
  const update = useUpdateListedIssue()
  const change = (patch: IssuePatch) => update.mutate({ key: issue.key, patch })
  const overdue = isOverdue(issue)
  const due = issue.deadline ? formatDeadline(issue.deadline) : null

  return (
    <motion.li {...rowMotion} className={styles.row} data-overdue={overdue || undefined}>
      <span className={styles.cellPriority}>
        <PriorityPicker value={issue.priority} onChange={(priority) => change({ priority })} />
      </span>
      <span className={styles.key}>{issue.key}</span>
      <span className={styles.cellStatus}>
        <StatusPicker value={issue.status} onChange={(status) => change({ status })} />
      </span>
      <span className={styles.main}>
        {/* The link's ::after covers the whole row, so a click anywhere but the pickers opens the issue. */}
        <Link to="/issues/$issueKey" params={{ issueKey: issue.key }} className={styles.issueTitle}>
          {issue.title}
        </Link>
        {/* Phones: the key and date move under the title. */}
        <span className={styles.subline} aria-hidden="true">
          <span className={styles.sublineKey}>{issue.key}</span>
          <SublineLabel labels={issue.labels} />
          {due && <span className={styles.sublineDue}>{overdue ? `Overdue · ${due}` : due}</span>}
        </span>
      </span>
      <Labels labels={issue.labels} />
      <span className={styles.due}>
        {due && (
          <span title={overdue ? `Overdue, due ${due}` : `Due ${due}`}>
            {due}
          </span>
        )}
      </span>
      <span className={styles.cellAssignee}>
        <AssigneePicker value={issue.assignee} onChange={(assignee) => change({ assignee })} />
      </span>
    </motion.li>
  )
}

function Group({ status, issues, onCreate }: { status: IssueStatus; issues: Issue[]; onCreate: () => void }) {
  const label = ISSUE_STATUS_LABEL[status]
  return (
    <section className={styles.group} aria-labelledby={`group-${status}`}>
      <div className={styles.groupHead}>
        <StatusGlyph status={status} className={styles.glyph} />
        <h2 id={`group-${status}`} className={styles.groupTitle}>
          {label}
        </h2>
        <span className={styles.groupCount}>{issues.length}</span>
        <Tooltip content={`New issue in ${label}`}>
          <button type="button" className={styles.groupAdd} aria-label={`New issue in ${label}`} onClick={onCreate}>
            <Icon icon={PlusSignIcon} size={16} />
          </button>
        </Tooltip>
      </div>
      <ul className={styles.rows}>
        <AnimatePresence initial={false} mode="popLayout">
          {issues.map((issue) => (
            <IssueRow key={issue.key} issue={issue} />
          ))}
        </AnimatePresence>
      </ul>
    </section>
  )
}

function LoadingList() {
  return (
    <div className={styles.groups} aria-busy="true" aria-label="Loading issues">
      {[4, 3].map((rows, group) => (
        <div key={group} className={styles.group} aria-hidden="true">
          <div className={styles.groupHead}>
            <span className={styles.placeholderDot} />
            <span className={styles.placeholder} style={{ width: 88 }} />
          </div>
          <ul className={styles.rows}>
            {Array.from({ length: rows }, (_, index) => (
              <li key={index} className={`${styles.row} ${styles.rowPlaceholder}`}>
                <span className={styles.cellPriority}>
                  <span className={styles.placeholderDot} />
                </span>
                <span className={styles.key}>
                  <span className={styles.placeholder} style={{ width: 44 }} />
                </span>
                <span className={styles.cellStatus}>
                  <span className={styles.placeholderDot} />
                </span>
                {/* Varying widths read as titles rather than one solid block. */}
                <span className={styles.main}>
                  <span className={styles.placeholder} style={{ width: `${38 + ((index * 23 + group * 11) % 34)}%` }} />
                </span>
                <span className={styles.labels} />
                <span className={styles.due} />
                <span className={styles.cellAssignee}>
                  <span className={styles.placeholderAvatar} />
                </span>
              </li>
            ))}
          </ul>
        </div>
      ))}
    </div>
  )
}

/** Arc version of the Issues screen: every issue in the workspace, grouped by status, with search and filters. */
export function ArcIssuesPage({ onOpenNavigation, team }: { onOpenNavigation?: () => void; team?: Team }) {
  const issues = useQuery(issuesQuery(team?.id))
  const members = useQuery(membersQuery).data ?? []
  const labels = useQuery(labelsQuery).data ?? []
  const [creating, setCreating] = useState<{ status?: IssueStatus } | null>(null)
  const [query, setQuery] = useState('')
  const [filters, setFilters] = useState<Filters>(NO_FILTERS)
  const searchRef = useRef<HTMLInputElement>(null)

  // "/" jumps to search, as in the rest of Sprout's lists.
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

  const all = issues.data ?? []
  const needle = query.trim().toLowerCase()
  const visible = all.filter(
    (issue) =>
      (!needle || issue.title.toLowerCase().includes(needle) || issue.key.toLowerCase().includes(needle)) &&
      (filters.statuses.length === 0 || filters.statuses.includes(issue.status)) &&
      (filters.assignees.length === 0 || filters.assignees.includes(issue.assignee?.id ?? NONE)) &&
      (filters.labels.length === 0 || issue.labels.some((label) => filters.labels.includes(label.id))),
  )
  const groups = useMemo(
    () =>
      ISSUE_GROUP_ORDER.map((status) => ({
        status,
        issues: visible.filter((issue) => issue.status === status).sort(compareIssues),
      })).filter((group) => group.issues.length > 0),
    [visible],
  )

  const statusCounts = useMemo(() => countBy(all, (issue) => [issue.status]), [all])
  const assigneeCounts = useMemo(() => countBy(all, (issue) => [issue.assignee?.id ?? NONE]), [all])
  const labelCounts = useMemo(() => countBy(all, (issue) => issue.labels.map((label) => label.id)), [all])
  const activeFilters = filters.statuses.length + filters.assignees.length + filters.labels.length
  const narrowed = needle !== '' || activeFilters > 0
  const set = (patch: Partial<Filters>) => setFilters((current) => ({ ...current, ...patch }))

  const newIssue = (
    <>
      <Button size="sm" data-arc-primary="" className={styles.newWide} onClick={() => setCreating({})}>
        <Icon icon={PlusSignIcon} size={16} />
        New issue
      </Button>
      <Tooltip content="New issue">
        <Button
          size="sm"
          iconOnly
          data-arc-primary=""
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
    body = <LoadingList />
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
          <Button size="sm" data-arc-primary="" onClick={() => setCreating({})}>
            <Icon icon={PlusSignIcon} size={16} />
            New issue
          </Button>
        }
      />
    )
  } else if (visible.length === 0) {
    body = (
      <EmptyState
        className={styles.state}
        icon={<Icon icon={Search01Icon} size={20} />}
        title="No issues match"
        description={needle ? `Nothing matches “${query.trim()}” with these filters.` : 'Try fewer filters.'}
        action={
          <Button
            size="sm"
            variant="secondary"
            onClick={() => {
              setQuery('')
              setFilters(NO_FILTERS)
            }}
          >
            Clear search and filters
          </Button>
        }
      />
    )
  } else {
    body = (
      <div className={styles.groups}>
        {groups.map((group) => (
          <Group
            key={group.status}
            status={group.status}
            issues={group.issues}
            onCreate={() => setCreating({ status: group.status })}
          />
        ))}
      </div>
    )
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
              {narrowed ? `${visible.length} of ${all.length}` : all.length}
            </span>
          )}
        </div>
        <div className={styles.actions}>{newIssue}</div>
      </header>

      <div className={styles.toolbar}>
        <div className={styles.search}>
          <SearchField
            ref={searchRef}
            label="Search issues"
            placeholder="Search issues"
            value={query}
            onValueChange={setQuery}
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
            options={labels.map((label) => ({ value: label.id, label: label.name, count: labelCounts[label.id] }))}
            value={filters.labels}
            onChange={(ids) => set({ labels: ids })}
            empty="No labels yet"
            trigger={<FilterButton label="Labels" active={filters.labels.length} />}
          />
          {activeFilters > 0 && (
            <button
              type="button"
              className={styles.clearFilters}
              aria-label="Clear filters"
              onClick={() => setFilters(NO_FILTERS)}
            >
              <span className={styles.clearText}>Clear</span>
              <Icon icon={Cancel01Icon} size={16} className={styles.clearIcon} />
            </button>
          )}
        </div>
      </div>

      <div className={styles.content}>{body}</div>

      <ArcNewIssueDialog
        initialTeamId={team?.id}
        open={creating !== null}
        status={creating?.status}
        onOpenChange={(open) => !open && setCreating(null)}
      />
    </div>
  )
}
