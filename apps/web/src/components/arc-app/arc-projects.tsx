import { AnimatePresence, motion } from 'motion/react'
import { rowMotion } from './row-motion'
import {
  AlertCircleIcon,
  Folder01Icon,
  GridViewIcon,
  LeftToRightListBulletIcon,
  Menu01Icon,
  PlusSignIcon,
  Search01Icon,
  UserIcon,
} from '@hugeicons/core-free-icons'
import { useQuery } from '@tanstack/react-query'
import { Link } from '@tanstack/react-router'
import { useEffect, useMemo, useRef, useState } from 'react'
import { Avatar } from '@/components/arc-v2/avatar/avatar'
import { Badge } from '@/components/arc-v2/badge/badge'
import { Button } from '@/components/arc-v2/button/button'
import { Card } from '@/components/arc-v2/card/card'
import { EmptyState } from '@/components/arc-v2/empty-state/empty-state'
import { Icon } from '@/components/arc-v2/lib/icons'
import { Progress } from '@/components/arc-v2/progress/progress'
import { SearchField } from '@/components/arc-v2/search-field/search-field'
import SegmentedControl from '@/components/arc-v2/segmented-control/segmented-control'
import { Skeleton } from '@/components/arc-v2/skeleton/skeleton'
import { ToggleGroup, ToggleGroupItem } from '@/components/arc-v2/toggle-group/toggle-group'
import { Tooltip } from '@/components/arc-v2/tooltip/tooltip'
import type { Project, ProjectStatus, Team } from '@/lib/api/client'
import { projectsQuery, teamProjectsQuery } from '@/lib/api/queries'
import { formatDeadline } from '@/lib/reference-data'
import { ArcNewProjectDialog } from './arc-new-project-dialog'
import { STATUS, STATUS_ORDER } from './arc-project-meta'
import styles from './arc-projects.module.css'

type Filter = 'all' | 'active' | 'planned' | 'completed'
type View = 'grid' | 'list'

const FILTERS: { value: Filter; label: string; match: (status: ProjectStatus) => boolean }[] = [
  { value: 'all', label: 'All', match: () => true },
  { value: 'active', label: 'Active', match: (status) => status === 'in_progress' },
  { value: 'planned', label: 'Planned', match: (status) => status === 'planned' },
  // One word for finished work everywhere: the filter, the card badge and the list all say "Completed".
  // Cancelled projects keep their own badge and show under All.
  { value: 'completed', label: 'Completed', match: (status) => status === 'completed' },
]

const VIEW_KEY = 'sprout.arc.projects.view'

function todayISO() {
  const now = new Date()
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`
}

/** "Due Dec 12", or "Overdue · Dec 2" for an open project past its date. */
function dueInfo(project: Project) {
  if (!project.targetDate) return { text: 'No target date', overdue: false, date: null }
  const open = project.status === 'in_progress' || project.status === 'planned'
  const overdue = open && project.targetDate < todayISO()
  const date = formatDeadline(project.targetDate)
  return { text: overdue ? `Overdue · ${date}` : `Due ${date}`, overdue, date }
}

function progressOf(project: Project) {
  return project.issueCount === 0 ? 0 : Math.round((project.doneCount / project.issueCount) * 100)
}

function StatusBadge({ status }: { status: ProjectStatus }) {
  const meta = STATUS[status]
  return (
    <Badge
      tone={meta.tone}
      size="sm"
      dot
      pill
      className={[styles.statusBadge, status === 'cancelled' ? styles.cancelled : ''].filter(Boolean).join(' ')}
    >
      {meta.label}
    </Badge>
  )
}

function ProgressLine({ project }: { project: Project }) {
  const label = project.issueCount === 0 ? 'No issues' : `${project.doneCount}/${project.issueCount}`
  return (
    <div className={styles.progress} data-status={project.status}>
      <Progress
        value={progressOf(project)}
        label={undefined}
        aria-label={`${project.name} progress`}
        aria-valuetext={
          project.issueCount === 0 ? 'No issues yet' : `${project.doneCount} of ${project.issueCount} issues done`
        }
        className={styles.progressBar}
      />
      <span className={styles.progressText}>{label}</span>
    </div>
  )
}

function ProjectCard({ project }: { project: Project }) {
  const due = dueInfo(project)
  return (
    <Link to="/projects/$projectId" params={{ projectId: project.id }} className={styles.cardLink}>
      <Card
        className={styles.card}
        title={project.name}
        description={project.description.trim() || 'No description yet.'}
        avatar={
          project.lead ? (
            <Avatar name={project.lead.name} size="sm" className={styles.leadAvatar} />
          ) : (
            <span className={styles.noLead} aria-hidden="true">
              <Icon icon={UserIcon} size={14} />
            </span>
          )
        }
        meta={project.lead?.name ?? 'No lead'}
        status={due.text}
        data-overdue={due.overdue || undefined}
      >
        <div className={styles.cardMeta}>
          <StatusBadge status={project.status} />
          {project.teams.length > 0 && (
            <span className={styles.teams} title={project.teams.map((team) => team.name).join(', ')}>
              {project.teams.map((team) => team.key).join(' · ')}
            </span>
          )}
        </div>
        <ProgressLine project={project} />
      </Card>
    </Link>
  )
}

function ProjectRow({ project }: { project: Project }) {
  const due = dueInfo(project)
  return (
    <motion.li {...rowMotion}>
      <Link to="/projects/$projectId" params={{ projectId: project.id }} className={styles.row}>
        <span className={styles.rowName}>
          <span className={styles.rowTitle}>{project.name}</span>
          {project.description.trim() && <span className={styles.rowDescription}>{project.description}</span>}
        </span>
        <span className={styles.rowStatus}>
          <StatusBadge status={project.status} />
        </span>
        <span className={styles.rowLead}>
          {project.lead ? (
            <>
              <Avatar name={project.lead.name} size="sm" className={styles.rowAvatar} />
              <span className={styles.rowLeadName}>{project.lead.name}</span>
            </>
          ) : (
            <span className={styles.muted}>No lead</span>
          )}
        </span>
        <span className={styles.rowProgress}>
          <ProgressLine project={project} />
        </span>
        <span className={styles.rowDue} data-overdue={due.overdue || undefined}>
          {due.date ?? <span className={styles.muted}>—</span>}
        </span>
      </Link>
    </motion.li>
  )
}

function LoadingGrid() {
  return (
    <div className={styles.grid} aria-busy="true" aria-label="Loading projects">
      {Array.from({ length: 6 }, (_, index) => (
        <div key={index} className={styles.cardPlaceholder}>
          <Skeleton lines={3} label="Loading project" />
          <div className={styles.placeholderBar} />
          <Skeleton avatar lines={1} label="Loading project lead" />
        </div>
      ))}
    </div>
  )
}

function LoadingList() {
  return (
    <div className={styles.listFrame} aria-busy="true" aria-label="Loading projects">
      {Array.from({ length: 5 }, (_, index) => (
        <div key={index} className={styles.rowPlaceholder}>
          <Skeleton lines={2} label="Loading project" />
        </div>
      ))}
    </div>
  )
}

/** Arc version of the Projects screen: every project in the workspace, as cards or a list. */
export function ArcProjectsPage({ onOpenNavigation, team }: { onOpenNavigation?: () => void; team?: Team }) {
  const projects = useQuery(team ? teamProjectsQuery(team.id) : projectsQuery)
  const [creating, setCreating] = useState(false)
  const [query, setQuery] = useState('')
  const [filter, setFilter] = useState<Filter>('all')
  const [view, setView] = useState<View>(() =>
    typeof window !== 'undefined' && window.localStorage.getItem(VIEW_KEY) === 'list' ? 'list' : 'grid',
  )
  const searchRef = useRef<HTMLInputElement>(null)

  useEffect(() => {
    window.localStorage.setItem(VIEW_KEY, view)
  }, [view])

  // "/" jumps to search, as in the rest of Sprout's lists.
  useEffect(() => {
    function onKey(event: KeyboardEvent) {
      const target = event.target as HTMLElement | null
      if (event.key !== '/' || event.metaKey || event.ctrlKey || event.altKey) return
      if (target?.closest('input, textarea, [contenteditable="true"]')) return
      event.preventDefault()
      searchRef.current?.focus()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])

  const sorted = useMemo(
    () =>
      [...(projects.data ?? [])].sort(
        (a, b) => STATUS_ORDER.indexOf(a.status) - STATUS_ORDER.indexOf(b.status) || a.name.localeCompare(b.name),
      ),
    [projects.data],
  )
  const counts = useMemo(
    () =>
      Object.fromEntries(
        FILTERS.map((option) => [option.value, sorted.filter((project) => option.match(project.status)).length]),
      ) as Record<Filter, number>,
    [sorted],
  )
  const needle = query.trim().toLowerCase()
  const match = FILTERS.find((option) => option.value === filter)!.match
  const visible = sorted.filter(
    (project) =>
      match(project.status) &&
      (!needle ||
        project.name.toLowerCase().includes(needle) ||
        project.description.toLowerCase().includes(needle) ||
        project.lead?.name.toLowerCase().includes(needle)),
  )

  const newProject = (
    <>
      <Button size="sm" data-arc-primary="" className={styles.newWide} onClick={() => setCreating(true)}>
        <Icon icon={PlusSignIcon} size={16} />
        New project
      </Button>
      <Tooltip content="New project">
        <Button
          size="sm"
          iconOnly
          data-arc-primary=""
          className={styles.newCompact}
          aria-label="New project"
          onClick={() => setCreating(true)}
        >
          <Icon icon={PlusSignIcon} size={16} />
        </Button>
      </Tooltip>
    </>
  )

  // Rendered twice: in the toolbar on wider panels, and in the header on phones so the filters get the full row.
  const viewToggle = (className: string) => (
    <ToggleGroup
      label="Layout"
      size="sm"
      value={view}
      onValueChange={(value) => value && setView(value as View)}
      className={className}
    >
      <ToggleGroupItem value="grid" label="Grid">
        <Icon icon={GridViewIcon} size={16} />
      </ToggleGroupItem>
      <ToggleGroupItem value="list" label="List">
        <Icon icon={LeftToRightListBulletIcon} size={16} />
      </ToggleGroupItem>
    </ToggleGroup>
  )

  let body
  if (projects.isPending) {
    body = view === 'grid' ? <LoadingGrid /> : <LoadingList />
  } else if (projects.isError) {
    body = (
      <EmptyState
        className={styles.state}
        icon={<Icon icon={AlertCircleIcon} size={20} />}
        title="Projects could not be loaded"
        description="Check your connection, then try again."
        action={
          <Button size="sm" variant="secondary" onClick={() => void projects.refetch()}>
            Try again
          </Button>
        }
      />
    )
  } else if (sorted.length === 0) {
    body = (
      <EmptyState
        className={styles.state}
        icon={<Icon icon={Folder01Icon} size={20} />}
        title={team ? `${team.name} has no projects yet` : 'No projects yet'}
        description={team ? 'Projects created here belong to this team. A project also appears here when it contains an issue from this team.' : 'A project groups issues from any team around one goal, and shows how far along it is.'}
        action={
          <Button size="sm" data-arc-primary="" onClick={() => setCreating(true)}>
            <Icon icon={PlusSignIcon} size={16} />
            New project
          </Button>
        }
      />
    )
  } else if (visible.length === 0) {
    body = (
      <EmptyState
        className={styles.state}
        icon={<Icon icon={Search01Icon} size={20} />}
        title={needle ? 'No matching projects' : 'Nothing here yet'}
        description={
          needle
            ? `No ${filter === 'all' ? '' : FILTERS.find((option) => option.value === filter)!.label.toLowerCase() + ' '}project matches “${query.trim()}”.`
            : 'No project has this status right now.'
        }
        action={
          <Button
            size="sm"
            variant="secondary"
            onClick={() => {
              setQuery('')
              setFilter('all')
            }}
          >
            Show all projects
          </Button>
        }
      />
    )
  } else if (view === 'grid') {
    body = (
      // data-count lets the grid pick a column count that leaves no lone card on the last row.
      <ul className={styles.grid} data-count={visible.length}>
        <AnimatePresence initial={false} mode="popLayout">
          {visible.map((project) => (
            <motion.li {...rowMotion} key={project.id} className={styles.gridItem}>
              <ProjectCard project={project} />
            </motion.li>
          ))}
        </AnimatePresence>
      </ul>
    )
  } else {
    body = (
      <div className={styles.listFrame}>
        <div className={styles.listHead} aria-hidden="true">
          <span>Project</span>
          <span>Status</span>
          <span>Lead</span>
          <span>Progress</span>
          <span className={styles.alignEnd}>Target</span>
        </div>
        <ul className={styles.list}>
          <AnimatePresence initial={false} mode="popLayout">
            {visible.map((project) => (
              <ProjectRow key={project.id} project={project} />
            ))}
          </AnimatePresence>
        </ul>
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
          <h1 className={styles.title}>Projects</h1>
          {projects.isSuccess && <span className={styles.titleCount}>{sorted.length}</span>}
        </div>
        <div className={styles.actions}>
          {viewToggle(styles.viewToggleCompact)}
          {newProject}
        </div>
      </header>

      <div className={styles.toolbar}>
        <div className={styles.search}>
          <SearchField
            ref={searchRef}
            label="Search projects"
            placeholder="Search projects"
            value={query}
            onValueChange={setQuery}
          />
        </div>
        <div className={styles.filters}>
          <SegmentedControl
            label="Filter by status"
            className={styles.segments}
            value={filter}
            onValueChange={(value) => setFilter(value as Filter)}
            options={FILTERS.map((option) => ({
              value: option.value,
              label: option.label,
              accessory: projects.isSuccess ? <span className={styles.segmentCount}>{counts[option.value]}</span> : undefined,
            }))}
          />
          {viewToggle(styles.viewToggle)}
        </div>
      </div>

      <div key={view + filter} className={styles.content}>{body}</div>

      <ArcNewProjectDialog initialTeamId={team?.id} open={creating} onOpenChange={setCreating} />
    </div>
  )
}

