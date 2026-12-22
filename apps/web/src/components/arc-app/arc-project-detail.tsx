import { AnimatePresence, motion } from 'motion/react'
import { rowMotion } from './row-motion'
import {
  AlertCircleIcon,
  ArrowDown01Icon,
  ArrowLeft01Icon,
  Calendar03Icon,
  Cancel01Icon,
  Folder01Icon,
  Menu01Icon,
  PlusSignIcon,
  Search01Icon,
  Task01Icon,
  UserGroupIcon,
} from '@hugeicons/core-free-icons'
import { useQuery } from '@tanstack/react-query'
import { Link, useNavigate } from '@tanstack/react-router'
import {
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type FormEvent,
  type KeyboardEvent,
  type RefObject,
} from 'react'
import { Avatar } from '@/components/arc-v2/avatar/avatar'
import { Badge } from '@/components/arc-v2/badge/badge'
import { Button } from '@/components/arc-v2/button/button'
import { DatePicker } from '@/components/arc-v2/date-picker/date-picker'
import { Dialog, DialogContent } from '@/components/arc-v2/dialog/dialog'
import { EmptyState } from '@/components/arc-v2/empty-state/empty-state'
import { Input } from '@/components/arc-v2/input/input'
import { Icon } from '@/components/arc-v2/lib/icons'
import { Progress } from '@/components/arc-v2/progress/progress'
import { SearchField } from '@/components/arc-v2/search-field/search-field'
import { Select } from '@/components/arc-v2/select/select'
import selectStyles from '@/components/arc-v2/select/select.module.css'
import { Textarea } from '@/components/arc-v2/textarea/textarea'
import { Tooltip } from '@/components/arc-v2/tooltip/tooltip'
import { compareIssues } from '@/components/issues/issue-meta'
import { ApiError, NotFoundError, type IssuePatch, type Project, type ProjectStatus, type Team } from '@/lib/api/client'
import {
  issuesQuery,
  labelsQuery,
  membersQuery,
  projectQuery,
  teamsQuery,
  useCreateIssue,
  useCreateLabel,
  useUpdateListedIssue,
  useUpdateProject,
} from '@/lib/api/queries'
import type { Issue, IssuePriority, IssueStatus, Named } from '@/lib/inbox-data'
import { formatDeadline } from '@/lib/reference-data'
import {
  ISSUE_GROUP_ORDER,
  ISSUE_STATUS_LABEL,
  ISSUE_STATUS_ORDER,
  PRIORITY_LABEL,
  PRIORITY_ORDER,
  PriorityGlyph,
  StatusGlyph,
  isOverdue,
} from './arc-issue-meta'
import {
  AssigneePicker,
  FilterButton,
  MenuCreateField,
  MultiMenu,
  NONE,
  PickMenu,
  PriorityPicker,
  StatusPicker,
  UnassignedMark,
  peopleOptions,
  statusOptions,
} from './arc-issue-menus'
// The project's issues use the Issues screen's own row and group styles, so a project's list reads exactly like it.
import issueStyles from './arc-issues.module.css'
import dialogStyles from './arc-new-issue-dialog.module.css'
import { STATUS, STATUS_ORDER } from './arc-project-meta'
import styles from './arc-project-detail.module.css'

/* ------------------------------------------------------------------------------------------------------------------
 * Helpers
 * ---------------------------------------------------------------------------------------------------------------- */

/** `YYYY-MM-DD` as a local date (not UTC midnight, which can show the day before). */
function fromISODate(value: string) {
  const [year, month, day] = value.split('-').map(Number)
  return new Date(year, month - 1, day)
}
function toISODate(date: Date) {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`
}
const todayISO = () => toISODate(new Date())

/** An open project past its target date. */
function isProjectOverdue(project: Project) {
  const open = project.status === 'in_progress' || project.status === 'planned'
  return open && project.targetDate !== null && project.targetDate < todayISO()
}

function percentOf(project: Pick<Project, 'issueCount' | 'doneCount'>) {
  return project.issueCount === 0 ? 0 : Math.round((project.doneCount / project.issueCount) * 100)
}

function countBy(issues: Issue[], keyOf: (issue: Issue) => string[]) {
  const counts: Record<string, number> = {}
  for (const issue of issues) for (const key of keyOf(issue)) counts[key] = (counts[key] ?? 0) + 1
  return counts
}

/** Sizes a textarea to its text. The stylesheet's min-height (a taller field while editing) is lifted while
 *  measuring, so the height kept after editing is the text's own, and the min-height still applies on top of it. */
function fitHeight(element: HTMLTextAreaElement) {
  element.style.minHeight = '0'
  element.style.height = 'auto'
  element.style.height = `${element.scrollHeight + element.offsetHeight - element.clientHeight}px`
  element.style.removeProperty('min-height')
}

/** Fits a textarea's height to its text, again whenever its width changes (the same text then wraps differently). */
function useAutoHeight(ref: RefObject<HTMLTextAreaElement | null>, text: string) {
  useLayoutEffect(() => {
    if (ref.current) fitHeight(ref.current)
  }, [ref, text])
  useEffect(() => {
    const element = ref.current
    if (!element || typeof ResizeObserver === 'undefined') return
    let width = element.clientWidth
    const observer = new ResizeObserver(() => {
      if (element.clientWidth === width) return
      width = element.clientWidth
      fitHeight(element)
    })
    observer.observe(element)
    return () => observer.disconnect()
  }, [ref])
}

/** A text field without chrome that grows with its content and saves when focus leaves it. Escape reverts. */
function EditableText({
  value,
  onCommit,
  label,
  placeholder,
  multiline = false,
  required = false,
  maxLength,
  className,
}: {
  value: string
  onCommit: (value: string) => void
  label: string
  placeholder?: string
  multiline?: boolean
  required?: boolean
  maxLength?: number
  className?: string
}) {
  const [draft, setDraft] = useState(value)
  const [committed, setCommitted] = useState(value)
  const element = useRef<HTMLTextAreaElement>(null)

  // A new value from outside (a server response, a failed save rolling back) replaces the draft.
  if (value !== committed) {
    setCommitted(value)
    setDraft(value)
  }

  useAutoHeight(element, draft)

  function commit() {
    const next = multiline ? draft.replace(/\s+$/, '') : draft.trim()
    if (required && !next) return setDraft(value)
    if (next !== value) onCommit(next)
  }

  return (
    <textarea
      ref={element}
      rows={1}
      value={draft}
      maxLength={maxLength}
      onChange={(event) => setDraft(multiline ? event.target.value : event.target.value.replace(/\n/g, ' '))}
      onBlur={commit}
      onKeyDown={(event) => {
        if (event.key === 'Escape') {
          setDraft(value)
          const target = event.currentTarget
          requestAnimationFrame(() => target.blur())
        } else if (event.key === 'Enter' && (!multiline || event.metaKey || event.ctrlKey)) {
          event.preventDefault()
          event.currentTarget.blur()
        }
      }}
      aria-label={label}
      placeholder={placeholder}
      spellCheck
      className={[styles.editable, className].filter(Boolean).join(' ')}
    />
  )
}

function TeamMark({ team }: { team: Pick<Team, 'name' | 'color'> }) {
  return (
    <span className={styles.teamMark} style={{ ['--team' as string]: team.color }} aria-hidden="true">
      {team.name.slice(0, 1).toUpperCase()}
    </span>
  )
}

function StatusBadge({ status }: { status: ProjectStatus }) {
  const meta = STATUS[status]
  return (
    <Badge tone={meta.tone} size="sm" dot pill className={styles.statusBadge} data-status={status}>
      {meta.label}
    </Badge>
  )
}

/** The project's progress bar: blue while open, green once everything is done or the project is completed. */
function ProgressBar({ project, className }: { project: Project; className?: string }) {
  return (
    <div className={[styles.progress, className].filter(Boolean).join(' ')} data-status={project.status}>
      <Progress
        value={percentOf(project)}
        label={undefined}
        aria-label="Issues done"
        aria-valuetext={
          project.issueCount === 0 ? 'No issues yet' : `${project.doneCount} of ${project.issueCount} issues done`
        }
        className={styles.progressBar}
      />
    </div>
  )
}

/* ------------------------------------------------------------------------------------------------------------------
 * Issue rows: the same markup and styles as the Issues screen
 * ---------------------------------------------------------------------------------------------------------------- */

function Labels({ labels }: { labels: Issue['labels'] }) {
  if (labels.length === 0) return <span className={issueStyles.labels} />
  const shown = labels.slice(0, 2)
  const rest = labels.length - shown.length
  const names = labels.map((label) => label.name).join(', ')
  return (
    <span className={issueStyles.labels} title={names}>
      <span className={issueStyles.srOnly}>Labels: {names}</span>
      {shown.map((label, index) => (
        <span key={label.id} className={issueStyles.label} data-extra={index > 0 || undefined} aria-hidden="true">
          {label.name}
        </span>
      ))}
      {rest > 0 && (
        <span className={issueStyles.label} data-more="wide" aria-hidden="true">
          +{rest}
        </span>
      )}
      {labels.length > 1 && (
        <span className={issueStyles.label} data-more="compact" aria-hidden="true">
          +{labels.length - 1}
        </span>
      )}
    </span>
  )
}

function SublineLabel({ labels }: { labels: Issue['labels'] }) {
  const [first] = labels
  if (!first) return null
  return (
    <span className={issueStyles.sublineLabels} title={labels.map((label) => label.name).join(', ')}>
      <span className={issueStyles.sublineLabel}>{first.name}</span>
      {labels.length > 1 && <span className={issueStyles.sublineMore}>+{labels.length - 1}</span>}
    </span>
  )
}

function IssueRow({ issue }: { issue: Issue }) {
  const update = useUpdateListedIssue()
  const change = (patch: IssuePatch) => update.mutate({ key: issue.key, patch })
  const overdue = isOverdue(issue)
  const due = issue.deadline ? formatDeadline(issue.deadline) : null

  return (
    <motion.li {...rowMotion} className={issueStyles.row} data-overdue={overdue || undefined}>
      <span className={issueStyles.cellPriority}>
        <PriorityPicker value={issue.priority} onChange={(priority) => change({ priority })} />
      </span>
      <span className={issueStyles.key}>{issue.key}</span>
      <span className={issueStyles.cellStatus}>
        <StatusPicker value={issue.status} onChange={(status) => change({ status })} />
      </span>
      <span className={issueStyles.main}>
        <Link to="/issues/$issueKey" params={{ issueKey: issue.key }} className={issueStyles.issueTitle}>
          {issue.title}
        </Link>
        <span className={issueStyles.subline} aria-hidden="true">
          <span className={issueStyles.sublineKey}>{issue.key}</span>
          <SublineLabel labels={issue.labels} />
          {due && <span className={issueStyles.sublineDue}>{overdue ? `Overdue · ${due}` : due}</span>}
        </span>
      </span>
      <Labels labels={issue.labels} />
      <span className={issueStyles.due}>
        {due && <span title={overdue ? `Overdue, due ${due}` : `Due ${due}`}>{due}</span>}
      </span>
      <span className={issueStyles.cellAssignee}>
        <AssigneePicker value={issue.assignee} onChange={(assignee) => change({ assignee })} />
      </span>
    </motion.li>
  )
}

function Group({ status, issues, onCreate }: { status: IssueStatus; issues: Issue[]; onCreate: () => void }) {
  const label = ISSUE_STATUS_LABEL[status]
  const id = `project-group-${status}`
  return (
    <section className={issueStyles.group} aria-labelledby={id}>
      <div className={issueStyles.groupHead}>
        <StatusGlyph status={status} className={issueStyles.glyph} />
        <h3 id={id} className={issueStyles.groupTitle}>
          {label}
        </h3>
        <span className={issueStyles.groupCount}>{issues.length}</span>
        <Tooltip content={`New issue in ${label}`}>
          <button type="button" className={issueStyles.groupAdd} aria-label={`New issue in ${label}`} onClick={onCreate}>
            <Icon icon={PlusSignIcon} size={16} />
          </button>
        </Tooltip>
      </div>
      <ul className={issueStyles.rows}>
        <AnimatePresence initial={false} mode="popLayout">
          {issues.map((issue) => (
            <IssueRow key={issue.key} issue={issue} />
          ))}
        </AnimatePresence>
      </ul>
    </section>
  )
}

function LoadingRows() {
  return (
    <div className={issueStyles.groups} aria-busy="true" aria-label="Loading issues">
      <div className={issueStyles.group} aria-hidden="true">
        <div className={issueStyles.groupHead}>
          <span className={issueStyles.placeholderDot} />
          <span className={issueStyles.placeholder} style={{ width: 88 }} />
        </div>
        <ul className={issueStyles.rows}>
          {[0, 1, 2, 3].map((index) => (
            <li key={index} className={`${issueStyles.row} ${issueStyles.rowPlaceholder}`}>
              <span className={issueStyles.cellPriority}>
                <span className={issueStyles.placeholderDot} />
              </span>
              <span className={issueStyles.key}>
                <span className={issueStyles.placeholder} style={{ width: 44 }} />
              </span>
              <span className={issueStyles.cellStatus}>
                <span className={issueStyles.placeholderDot} />
              </span>
              <span className={issueStyles.main}>
                <span className={issueStyles.placeholder} style={{ width: `${40 + ((index * 23) % 34)}%` }} />
              </span>
              <span className={issueStyles.labels} />
              <span className={issueStyles.due} />
              <span className={issueStyles.cellAssignee}>
                <span className={issueStyles.placeholderAvatar} />
              </span>
            </li>
          ))}
        </ul>
      </div>
    </div>
  )
}

/* ------------------------------------------------------------------------------------------------------------------
 * The project's issues: search, filters and status groups, as on the Issues screen
 * ---------------------------------------------------------------------------------------------------------------- */

interface Filters {
  statuses: string[]
  assignees: string[]
  labels: string[]
}
const NO_FILTERS: Filters = { statuses: [], assignees: [], labels: [] }

function ProjectIssues({ projectId, onCreate }: { projectId: string; onCreate: (status?: IssueStatus) => void }) {
  const issues = useQuery(issuesQuery(undefined, projectId))
  const members = useQuery(membersQuery).data ?? []
  const labels = useQuery(labelsQuery).data ?? []
  const [query, setQuery] = useState('')
  const [filters, setFilters] = useState<Filters>(NO_FILTERS)
  const set = (patch: Partial<Filters>) => setFilters((current) => ({ ...current, ...patch }))

  const all = useMemo(() => issues.data ?? [], [issues.data])
  const needle = query.trim().toLowerCase()
  const visible = all.filter(
    (issue) =>
      (!needle || issue.title.toLowerCase().includes(needle) || issue.key.toLowerCase().includes(needle)) &&
      (filters.statuses.length === 0 || filters.statuses.includes(issue.status)) &&
      (filters.assignees.length === 0 || filters.assignees.includes(issue.assignee?.id ?? NONE)) &&
      (filters.labels.length === 0 || issue.labels.some((label) => filters.labels.includes(label.id))),
  )
  const groups = ISSUE_GROUP_ORDER.map((status) => ({
    status,
    issues: visible.filter((issue) => issue.status === status).sort(compareIssues),
  })).filter((group) => group.issues.length > 0)

  const statusCounts = useMemo(() => countBy(all, (issue) => [issue.status]), [all])
  const assigneeCounts = useMemo(() => countBy(all, (issue) => [issue.assignee?.id ?? NONE]), [all])
  const labelCounts = useMemo(() => countBy(all, (issue) => issue.labels.map((label) => label.id)), [all])
  // Only the labels this project's issues use are worth filtering by.
  const usedLabels = labels.filter((label) => labelCounts[label.id])
  const activeFilters = filters.statuses.length + filters.assignees.length + filters.labels.length
  const narrowed = needle !== '' || activeFilters > 0

  let body
  if (issues.isPending) {
    body = <LoadingRows />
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
          <Button size="sm" data-arc-primary="" onClick={() => onCreate()}>
            <Icon icon={PlusSignIcon} size={16} />
            New issue
          </Button>
        }
      />
    )
  } else if (visible.length === 0) {
    body = (
      <EmptyState
        className={styles.sectionState}
        icon={<Icon icon={Search01Icon} size={20} />}
        title="No issues match"
        description={needle ? `Nothing in this project matches “${query.trim()}” with these filters.` : 'Try fewer filters.'}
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
      <div className={issueStyles.groups}>
        {groups.map((group) => (
          <Group key={group.status} status={group.status} issues={group.issues} onCreate={() => onCreate(group.status)} />
        ))}
      </div>
    )
  }

  return (
    <section className={styles.issues} aria-labelledby="project-issues">
      <div className={styles.issuesHead}>
        <h2 id="project-issues" className={styles.sectionTitle}>
          Issues
        </h2>
        {issues.isSuccess && (
          <span className={styles.sectionCount} aria-live="polite">
            {narrowed ? `${visible.length} of ${all.length}` : all.length}
          </span>
        )}
      </div>
      {issues.isSuccess && all.length > 0 && (
        <div className={`${issueStyles.toolbar} ${styles.toolbar}`}>
          <div className={issueStyles.search}>
            <SearchField
              label="Search this project's issues"
              placeholder="Search issues"
              value={query}
              onValueChange={setQuery}
            />
          </div>
          <div className={issueStyles.filters} role="group" aria-label="Filters">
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
              options={usedLabels.map((label) => ({ value: label.id, label: label.name, count: labelCounts[label.id] }))}
              value={filters.labels}
              onChange={(ids) => set({ labels: ids })}
              empty="No labels on these issues"
              trigger={<FilterButton label="Labels" active={filters.labels.length} />}
            />
            {activeFilters > 0 && (
              <button
                type="button"
                className={issueStyles.clearFilters}
                aria-label="Clear filters"
                onClick={() => setFilters(NO_FILTERS)}
              >
                <span className={issueStyles.clearText}>Clear</span>
                <Icon icon={Cancel01Icon} size={16} className={issueStyles.clearIcon} />
              </button>
            )}
          </div>
        </div>
      )}
      {body}
    </section>
  )
}

/* ------------------------------------------------------------------------------------------------------------------
 * Properties
 * ---------------------------------------------------------------------------------------------------------------- */

function Property({ label, children, align }: { label: string; children: React.ReactNode; align?: 'top' }) {
  return (
    <div className={styles.prop} data-align={align}>
      <dt className={styles.propLabel}>{label}</dt>
      <dd className={styles.propValue}>{children}</dd>
    </div>
  )
}

function Properties({
  project,
  issues,
  onChange,
}: {
  project: Project
  issues: Issue[] | undefined
  onChange: (changes: Parameters<ReturnType<typeof useUpdateProject>['mutate']>[0]) => void
}) {
  const members = useQuery(membersQuery).data ?? []
  const teams = useQuery(teamsQuery).data ?? []
  const people =
    project.lead && !members.some((member) => member.id === project.lead?.id) ? [project.lead, ...members] : members
  const teamIds = project.teams.map((team) => team.id)
  const overdue = isProjectOverdue(project)
  const percent = percentOf(project)
  const byStatus = issues ? countBy(issues, (issue) => [issue.status]) : null
  const created = new Date(project.createdAt).toLocaleDateString('en-US', {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
  })

  return (
    <>
      <section className={styles.sideSection} aria-labelledby="project-properties">
        <h2 id="project-properties" className={styles.sideHeading}>
          Properties
        </h2>
        <dl className={styles.props}>
          <Property label="Status">
            <PickMenu
              label="Status"
              options={STATUS_ORDER.map((status) => ({
                value: status,
                label: STATUS[status].label,
                icon: <span className={styles.statusDot} data-status={status} />,
              }))}
              value={project.status}
              onChange={(status) => status !== project.status && onChange({ status: status as ProjectStatus })}
              trigger={
                <button type="button" className={styles.propButton} aria-label={`Status: ${STATUS[project.status].label}`}>
                  <span className={styles.statusDot} data-status={project.status} aria-hidden="true" />
                  <span className={styles.propText}>{STATUS[project.status].label}</span>
                </button>
              }
            />
          </Property>
          <Property label="Lead">
            <PickMenu
              label="Lead"
              options={peopleOptions(people).map((option) =>
                option.value === NONE ? { ...option, label: 'No lead' } : option,
              )}
              value={project.lead?.id ?? NONE}
              onChange={(id) => {
                if (id === (project.lead?.id ?? NONE)) return
                const person = people.find((member) => member.id === id)
                onChange({ lead: person ? { id: person.id, name: person.name } : null })
              }}
              trigger={
                <button type="button" className={styles.propButton} aria-label={`Lead: ${project.lead?.name ?? 'none'}`}>
                  {project.lead ? (
                    <Avatar name={project.lead.name} size="sm" className={styles.propAvatar} />
                  ) : (
                    <UnassignedMark className={styles.propUnassigned} />
                  )}
                  <span className={styles.propText} data-muted={!project.lead || undefined}>
                    {project.lead?.name ?? 'No lead'}
                  </span>
                </button>
              }
            />
          </Property>
          <Property label="Target">
            <div className={styles.dateField}>
              <DatePicker
                label="Target date"
                placeholder="No target date"
                className={styles.date}
                data-overdue={overdue || undefined}
                value={project.targetDate ? fromISODate(project.targetDate) : undefined}
                onChange={(date) => {
                  const targetDate = date ? toISODate(date) : null
                  if (targetDate !== project.targetDate) onChange({ targetDate })
                }}
                showToday
              />
            </div>
          </Property>
          <Property label="Teams" align="top">
            <MultiMenu
              label="Teams"
              options={teams.map((team) => ({ value: team.id, label: team.name, icon: <TeamMark team={team} /> }))}
              value={teamIds}
              onChange={(ids) => onChange({ teamIds: ids })}
              empty="No teams yet"
              trigger={
                <button
                  type="button"
                  className={`${styles.propButton} ${styles.teamsButton}`}
                  aria-label={
                    project.teams.length > 0 ? `Teams: ${project.teams.map((team) => team.name).join(', ')}` : 'Teams: none'
                  }
                >
                  {project.teams.length > 0 ? (
                    project.teams.map((team) => {
                      const full = teams.find((candidate) => candidate.id === team.id)
                      return (
                        <span key={team.id} className={styles.teamPill}>
                          {full && <TeamMark team={full} />}
                          {team.name}
                        </span>
                      )
                    })
                  ) : (
                    <>
                      <Icon icon={UserGroupIcon} size={16} className={styles.propIcon} />
                      <span className={styles.propText} data-muted="">
                        Add teams
                      </span>
                    </>
                  )}
                </button>
              }
            />
          </Property>
        </dl>
      </section>

      <section className={styles.sideSection} aria-labelledby="project-progress">
        <div className={styles.progressHead}>
          <h2 id="project-progress" className={styles.sideHeading}>
            Progress
          </h2>
          <span className={styles.progressPercent}>{project.issueCount === 0 ? '—' : `${percent}%`}</span>
        </div>
        <ProgressBar project={project} />
        <p className={styles.progressCaption}>
          {project.issueCount === 0
            ? 'No issues yet'
            : `${project.doneCount} of ${project.issueCount} ${project.issueCount === 1 ? 'issue' : 'issues'} done`}
        </p>
        {byStatus && project.issueCount > 0 && (
          <ul className={styles.breakdown} aria-label="Issues by status">
            {ISSUE_STATUS_ORDER.map((status) => (
              <li key={status} className={styles.breakdownItem}>
                <StatusGlyph status={status} className={issueStyles.glyph} />
                <span className={styles.breakdownLabel}>{ISSUE_STATUS_LABEL[status]}</span>
                <span className={styles.breakdownCount}>{byStatus[status] ?? 0}</span>
              </li>
            ))}
          </ul>
        )}
      </section>

      <p className={styles.created}>Created {created}</p>
    </>
  )
}

/* ------------------------------------------------------------------------------------------------------------------
 * New issue in this project
 * ---------------------------------------------------------------------------------------------------------------- */

/** The Issues screen's "New issue" dialog with the project already set (and shown, not asked). */
function ProjectNewIssueDialog({
  project,
  open,
  status,
  onOpenChange,
}: {
  project: Project
  open: boolean
  status?: IssueStatus
  onOpenChange: (open: boolean) => void
}) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        title="New issue"
        description={`Filed under ${project.name}.`}
        className={dialogStyles.dialog}
      >
        {open && <NewIssueForm project={project} initialStatus={status ?? 'todo'} onDone={() => onOpenChange(false)} />}
      </DialogContent>
    </Dialog>
  )
}

function NewIssueForm({
  project,
  initialStatus,
  onDone,
}: {
  project: Project
  initialStatus: IssueStatus
  onDone: () => void
}) {
  const createIssue = useCreateIssue()
  const createLabel = useCreateLabel()
  const navigate = useNavigate()
  const labelsId = useId()
  const teams = (useQuery(teamsQuery).data ?? []).filter((team) => team.joined)
  const members = useQuery(membersQuery).data ?? []
  const knownLabels = useQuery(labelsQuery).data ?? []

  const [title, setTitle] = useState('')
  const [description, setDescription] = useState('')
  const [pickedTeam, setPickedTeam] = useState<string>()
  const [status, setStatus] = useState<IssueStatus>(initialStatus)
  const [priority, setPriority] = useState<IssuePriority>('none')
  const [assigneeId, setAssigneeId] = useState(NONE)
  const [labels, setLabels] = useState<Named[]>([])

  // Default to one of the project's own teams, else the first team the user is in.
  const teamId =
    pickedTeam ?? teams.find((team) => project.teams.some((own) => own.id === team.id))?.id ?? teams[0]?.id
  const trimmed = title.trim()
  const canSubmit = trimmed !== '' && teamId !== undefined && !createIssue.isPending
  const allLabels = [...knownLabels, ...labels.filter((label) => !knownLabels.some((known) => known.id === label.id))]

  function submit(event?: FormEvent) {
    event?.preventDefault()
    if (!canSubmit || !teamId) return
    const assignee = members.find((member) => member.id === assigneeId)
    createIssue.mutate(
      {
        teamId,
        title: trimmed,
        description,
        status,
        priority,
        assignee: assignee ? { id: assignee.id, name: assignee.name } : null,
        project: { id: project.id, name: project.name },
        labels,
      },
      {
        onSuccess: (issue) => {
          onDone()
          void navigate({ to: '/issues/$issueKey', params: { issueKey: issue.key } })
        },
      },
    )
  }

  function submitOnModEnter(event: KeyboardEvent) {
    if (event.key !== 'Enter' || !(event.metaKey || event.ctrlKey)) return
    event.preventDefault()
    submit()
  }

  const labelSummary = labels.length === 0 ? 'No labels' : labels.map((label) => label.name).join(', ')

  return (
    <form className={dialogStyles.form} onSubmit={submit} onKeyDown={submitOnModEnter}>
      <Input
        label="Title"
        autoFocus
        required
        placeholder="Issue title"
        value={title}
        onChange={(event) => {
          setTitle(event.target.value)
          createIssue.reset()
        }}
      />
      <Textarea
        label="Description"
        placeholder="Add a description"
        rows={3}
        value={description}
        onChange={(event) => setDescription(event.target.value)}
      />
      <div className={dialogStyles.pair}>
        <Select
          label="Team"
          value={teamId ?? ''}
          placeholder="Loading teams"
          onValueChange={setPickedTeam}
          options={teams.map((team) => ({ value: team.id, label: team.name }))}
        />
        <Select
          label="Status"
          value={status}
          onValueChange={(value) => setStatus(value as IssueStatus)}
          options={ISSUE_STATUS_ORDER.map((value) => ({
            value,
            label: ISSUE_STATUS_LABEL[value],
            icon: <StatusGlyph status={value} className={issueStyles.glyph} />,
          }))}
        />
      </div>
      <div className={dialogStyles.pair}>
        <Select
          label="Priority"
          value={priority}
          onValueChange={(value) => setPriority(value as IssuePriority)}
          options={PRIORITY_ORDER.map((value) => ({
            value,
            label: PRIORITY_LABEL[value],
            icon: <PriorityGlyph priority={value} className={issueStyles.glyph} />,
          }))}
        />
        <Select
          label="Assignee"
          value={assigneeId}
          onValueChange={setAssigneeId}
          options={[
            { value: NONE, label: 'Unassigned' },
            ...members.map((member) => ({
              value: member.id,
              label: member.name,
              icon: <Avatar name={member.name} size="sm" className={dialogStyles.optionAvatar} />,
            })),
          ]}
        />
      </div>
      <div className={selectStyles.field}>
        <label htmlFor={labelsId}>Labels</label>
        <MultiMenu
          label="Labels"
          options={allLabels.map((label) => ({ value: label.id, label: label.name }))}
          value={labels.map((label) => label.id)}
          onChange={(ids) => setLabels(allLabels.filter((label) => ids.includes(label.id)))}
          empty="No labels yet"
          footer={
            <MenuCreateField
              placeholder="New label"
              pending={createLabel.isPending}
              error={createLabel.error}
              onCreate={(name) =>
                createLabel.mutate(name, { onSuccess: (label) => setLabels((current) => [...current, label]) })
              }
            />
          }
          trigger={
            <button type="button" id={labelsId} className={selectStyles.trigger}>
              <span className={dialogStyles.labelsValue} data-placeholder={labels.length === 0 || undefined}>
                {labelSummary}
              </span>
              <Icon icon={ArrowDown01Icon} size={16} className={selectStyles.chevron} />
            </button>
          }
        />
      </div>
      <div className={dialogStyles.footer}>
        {createIssue.isError && (
          <p role="alert" className={dialogStyles.error}>
            The issue could not be created. Try again.
          </p>
        )}
        <Button type="button" variant="ghost" size="sm" onClick={onDone}>
          Cancel
        </Button>
        <Button type="submit" size="sm" data-arc-primary="" disabled={!canSubmit} loading={createIssue.isPending}>
          Create issue
        </Button>
      </div>
    </form>
  )
}

/* ------------------------------------------------------------------------------------------------------------------
 * Page
 * ---------------------------------------------------------------------------------------------------------------- */

function LoadedProject({ project, onCreate }: { project: Project; onCreate: (status?: IssueStatus) => void }) {
  const update = useUpdateProject(project.id)
  // Shares its cache entry with the issue list below, so this does not fetch twice.
  const issues = useQuery(issuesQuery(undefined, project.id)).data
  const change = (changes: Parameters<typeof update.mutate>[0]) => update.mutate(changes)
  const overdue = isProjectOverdue(project)

  return (
    <div className={styles.scroll}>
      {update.isError && (
        <p role="alert" className={styles.alert}>
          <Icon icon={AlertCircleIcon} size={16} />
          {update.error instanceof ApiError && update.error.status === 409
            ? update.error.message
            : 'That change could not be saved. Check your connection and try again.'}
        </p>
      )}
      <div className={styles.layout}>
        <section className={styles.head} aria-label="Project">
          <span className={styles.eyebrow}>
            <Icon icon={Folder01Icon} size={14} />
            Project
          </span>
          <EditableText
            value={project.name}
            onCommit={(name) => change({ name })}
            label="Project name"
            required
            maxLength={60}
            className={styles.title}
          />
          {/* A one-line summary for wide panels; the properties card under it carries the same on narrow ones. */}
          <div className={styles.summary}>
            <StatusBadge status={project.status} />
            <span className={styles.summaryItem}>
              {project.lead ? (
                <Avatar name={project.lead.name} size="sm" className={styles.summaryAvatar} />
              ) : (
                <UnassignedMark className={styles.summaryAvatar} />
              )}
              <span data-muted={!project.lead || undefined}>{project.lead?.name ?? 'No lead'}</span>
            </span>
            <span className={styles.summaryItem} data-overdue={overdue || undefined}>
              <Icon icon={Calendar03Icon} size={16} className={styles.summaryIcon} />
              <span data-muted={!project.targetDate || undefined}>
                {project.targetDate
                  ? `${overdue ? 'Overdue · ' : 'Target '}${formatDeadline(project.targetDate)}`
                  : 'No target date'}
              </span>
            </span>
            <span className={`${styles.summaryItem} ${styles.summaryProgress}`}>
              <ProgressBar project={project} className={styles.summaryBar} />
              <span className={styles.summaryCount}>
                {project.issueCount === 0 ? 'No issues' : `${project.doneCount}/${project.issueCount} done`}
              </span>
            </span>
          </div>
          <EditableText
            value={project.description}
            onCommit={(description) => change({ description })}
            label="Description"
            placeholder="Add a description…"
            multiline
            className={styles.description}
          />
        </section>

        <aside className={styles.side} aria-label="Project properties">
          <div className={styles.sideInner}>
            <Properties project={project} issues={issues} onChange={change} />
          </div>
        </aside>

        <div className={styles.issuesArea}>
          <ProjectIssues projectId={project.id} onCreate={onCreate} />
        </div>
      </div>
    </div>
  )
}

function LoadingProject() {
  return (
    <div className={styles.scroll} aria-busy="true" aria-label="Loading project">
      <div className={styles.layout} aria-hidden="true">
        <div className={styles.head}>
          <span className={styles.placeholder} style={{ width: 64 }} />
          <span className={styles.placeholder} style={{ width: '48%', height: 22 }} />
          <span className={styles.placeholder} style={{ width: '70%' }} />
          <span className={styles.placeholder} style={{ width: '86%' }} />
        </div>
        <div className={styles.side}>
          <div className={styles.sideInner}>
            {[54, 46, 60, 40].map((width, index) => (
              <span key={index} className={styles.placeholderRow}>
                <span className={styles.placeholder} style={{ width: 52 }} />
                <span className={styles.placeholder} style={{ width: `${width}%` }} />
              </span>
            ))}
          </div>
        </div>
        <div className={styles.issuesArea}>
          <LoadingRows />
        </div>
      </div>
    </div>
  )
}

/** Arc version of a project's page: what it is, who leads it, how far along it is, and its issues. */
export function ArcProjectDetailPage({ projectId, onOpenNavigation }: { projectId: string; onOpenNavigation: () => void }) {
  const project = useQuery(projectQuery(projectId))
  const navigate = useNavigate()
  const [creating, setCreating] = useState<{ status?: IssueStatus } | null>(null)
  const create = (status?: IssueStatus) => setCreating({ status })

  let body
  if (project.isPending) {
    body = <LoadingProject />
  } else if (project.isError) {
    const missing = project.error instanceof NotFoundError
    body = (
      <EmptyState
        className={styles.state}
        icon={<Icon icon={missing ? Search01Icon : AlertCircleIcon} size={20} />}
        title={missing ? 'Project not found' : 'This project could not be loaded'}
        description={
          missing ? 'It may have been removed, or the link may be wrong.' : 'Check your connection, then try again.'
        }
        action={
          missing ? (
            <Button size="sm" variant="secondary" onClick={() => void navigate({ to: '/projects' })}>
              All projects
            </Button>
          ) : (
            <Button size="sm" variant="secondary" onClick={() => void project.refetch()}>
              Try again
            </Button>
          )
        }
      />
    )
  } else {
    // Keyed so a half-typed edit never carries over to another project.
    body = <LoadedProject key={project.data.id} project={project.data} onCreate={create} />
  }

  return (
    <div className={styles.page}>
      <header className={styles.header}>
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
        <nav aria-label="Breadcrumb" className={styles.crumbs}>
          <Link to="/projects" className={styles.back}>
            <Icon icon={ArrowLeft01Icon} size={16} />
            <span>Projects</span>
          </Link>
          {!project.isPending && (
            <>
              <span className={styles.crumbSep} aria-hidden="true">
                /
              </span>
              <span className={styles.crumbName} aria-current="page">
                {project.data?.name ?? (project.error instanceof NotFoundError ? 'Not found' : 'Project')}
              </span>
            </>
          )}
        </nav>
        {project.isSuccess && (
          <>
            <Button size="sm" data-arc-primary="" className={styles.newWide} onClick={() => create()}>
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
                onClick={() => create()}
              >
                <Icon icon={PlusSignIcon} size={16} />
              </Button>
            </Tooltip>
          </>
        )}
      </header>

      {body}

      {project.isSuccess && (
        <ProjectNewIssueDialog
          project={project.data}
          open={creating !== null}
          status={creating?.status}
          onOpenChange={(open) => !open && setCreating(null)}
        />
      )}
    </div>
  )
}
