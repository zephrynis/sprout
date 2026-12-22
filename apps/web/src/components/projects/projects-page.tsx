import { IconChevronRight, IconFolderFilled, IconPlus } from '@tabler/icons-react'
import { useQuery } from '@tanstack/react-query'
import { Link } from '@tanstack/react-router'
import { useState } from 'react'
import { PersonAvatar } from '@/components/inbox/detail-parts'
import { EmptyState, ErrorState, PageHeader } from '@/components/states'
import { TeamIcon } from '@/components/team-icon'
import { Badge as ArcBadge } from '@/components/arc/badge/badge'
import { Button as ArcButton } from '@/components/arc/button/button'
import { Card as ArcCard } from '@/components/arc/card/card'
import { Skeleton } from '@/components/ui/skeleton'
import type { Project, Team } from '@/lib/api/client'
import { projectsQuery, teamProjectsQuery } from '@/lib/api/queries'
import { formatDeadline } from '@/lib/reference-data'
import { CreateProjectDialog } from './create-project-dialog'
import { PROJECT_STATUS, PROJECT_STATUS_ORDER } from './project-meta'
import styles from './projects-page.module.css'

const BADGE_TONE = { planned: 'neutral', in_progress: 'warning', completed: 'success', cancelled: 'danger' } as const

/** One project as an Arc card: name, description, status badge, lead, and progress with the due date in words. */
function ProjectCard({ project }: { project: Project }) {
  const status = PROJECT_STATUS[project.status]
  const progress =
    project.issueCount === 0
      ? 'No issues yet'
      : `${project.doneCount} of ${project.issueCount} ${project.issueCount === 1 ? 'issue' : 'issues'} done`
  return (
    <li className="min-w-0">
      <Link
        to="/projects/$projectId"
        params={{ projectId: project.id }}
        className="block h-full min-w-0 rounded-[var(--radius-panel)] outline-none focus-visible:ring-2 focus-visible:ring-[var(--border-strong)] [&>article]:h-full"
      >
        <ArcCard
          title={project.name}
          description={project.description || 'No description yet.'}
          action={
            <ArcBadge tone={BADGE_TONE[project.status]} size="md" pill dot>
              {status.label}
            </ArcBadge>
          }
          avatar={
            project.lead ? (
              <PersonAvatar
                name={project.lead.name}
                className="[&_[data-slot=avatar-fallback]]:text-[11px] [&_[data-slot=avatar-fallback]]:font-medium"
              />
            ) : undefined
          }
          meta={project.lead ? project.lead.name : 'No lead'}
          status={project.targetDate ? `${progress} · due ${formatDeadline(project.targetDate)}` : progress}
        />
      </Link>
    </li>
  )
}
/** A list of projects: every one in the workspace, or those that belong to a team. */
export function ProjectsPage({ team }: { team?: Team }) {
  const projects = useQuery(team ? teamProjectsQuery(team.id) : projectsQuery)
  const [creating, setCreating] = useState(false)
  const sorted = [...(projects.data ?? [])].sort(
    (a, b) =>
      PROJECT_STATUS_ORDER.indexOf(a.status) - PROJECT_STATUS_ORDER.indexOf(b.status) ||
      a.name.localeCompare(b.name),
  )

  const newProject = (
    <ArcButton variant="primary" size="sm" aria-label="New project" onClick={() => setCreating(true)}>
      <IconPlus aria-hidden="true" className="size-4" />
      <span className="max-sm:hidden">New project</span>
    </ArcButton>
  )

  // The page is its own Arc region: header and body share Arc's background, text and border tokens, while the app shell around it stays Sprout's.
  return (
    <div className={`arc-scope ${styles.surface} flex min-h-0 min-w-0 flex-1 flex-col bg-[var(--background)] text-[var(--foreground)]`}>
      <PageHeader>
        <h1 className="flex min-w-0 items-center gap-2">
          {team && (
            <>
              <TeamIcon team={team} />
              <span className="truncate text-[var(--text-secondary)]">{team.name}</span>
              <IconChevronRight aria-hidden="true" className="size-3.5 shrink-0 text-[var(--text-muted)]" />
            </>
          )}
          <span className="text-[length:var(--text-xl)] font-semibold tracking-[var(--tracking-body)]">Projects</span>
        </h1>
        {projects.isSuccess && (
          <span className="mt-0.5 text-[var(--text-secondary)] tabular-nums">{sorted.length}</span>
        )}
        <div className="ml-auto shrink-0">{newProject}</div>
      </PageHeader>

      {projects.isPending ? (
        <div aria-busy="true" aria-label="Loading projects" className="flex-1 overflow-hidden">
          {Array.from({ length: 4 }, (_, index) => (
            <div key={index} className="flex h-11 items-center gap-3 border-b border-border/60 px-4">
              <Skeleton className="size-4 rounded-full" />
              <Skeleton className="h-3.5" style={{ width: `${20 + ((index * 13) % 25)}%` }} />
              <Skeleton className="ml-auto h-1.5 w-20" />
              <Skeleton className="size-5 rounded-full" />
            </div>
          ))}
        </div>
      ) : projects.isError ? (
        <ErrorState title="Projects could not be loaded" onRetry={() => projects.refetch()} />
      ) : sorted.length === 0 ? (
        <EmptyState
          icon={IconFolderFilled}
          title={team ? `${team.name} has no projects yet` : 'No projects yet'}
          description={
            team
              ? 'Projects created here belong to this team. A project from elsewhere also appears once one of this team’s issues is added to it.'
              : 'A project groups issues from any team around one goal, and shows how far along it is.'
          }
          action={newProject}
        />
      ) : (
        <div className="@container min-w-0 flex-1 overflow-y-auto p-3 sm:p-6">
          <ul className="grid min-w-0 grid-cols-1 gap-3 sm:gap-4 @2xl:grid-cols-2">
            {sorted.map((project) => (
              <ProjectCard key={project.id} project={project} />
            ))}
          </ul>
        </div>
      )}
      <CreateProjectDialog open={creating} onOpenChange={setCreating} teamId={team?.id} />
    </div>
  )
}
