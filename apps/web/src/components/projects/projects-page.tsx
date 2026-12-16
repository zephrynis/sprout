import { IconChevronRight, IconFolderFilled, IconPlus } from '@tabler/icons-react'
import { useQuery } from '@tanstack/react-query'
import { Link } from '@tanstack/react-router'
import { useState } from 'react'
import { PersonAvatar } from '@/components/inbox/detail-parts'
import { EmptyState, ErrorState, PageHeader } from '@/components/states'
import { TeamIcon } from '@/components/team-icon'
import { Button } from '@/components/ui/button'
import { Skeleton } from '@/components/ui/skeleton'
import type { Project, Team } from '@/lib/api/client'
import { projectsQuery, teamProjectsQuery } from '@/lib/api/queries'
import { formatDeadline } from '@/lib/reference-data'
import { cn } from '@/lib/utils'
import { CreateProjectDialog } from './create-project-dialog'
import { PROJECT_STATUS, PROJECT_STATUS_ORDER, ProjectProgress } from './project-meta'

function ProjectRow({ project }: { project: Project }) {
  const status = PROJECT_STATUS[project.status]
  return (
    <li className="relative flex h-11 items-center gap-3 border-b border-border/60 px-4 text-sm hover:bg-accent/40">
      <status.icon
        role="img"
        aria-label={status.label}
        title={status.label}
        className={cn('size-4 shrink-0', status.className)}
      />
      {/* The link's ::after covers the whole row, so clicking anywhere on it opens the project. */}
      <Link
        to="/projects/$projectId"
        params={{ projectId: project.id }}
        className="min-w-0 flex-1 truncate font-medium outline-none after:absolute after:inset-0 focus-visible:underline"
      >
        {project.name}
      </Link>
      <span className="w-24 shrink-0 text-xs text-muted-foreground max-lg:hidden">{status.label}</span>
      <ProjectProgress project={project} className="w-36 shrink-0 max-sm:hidden" />
      <span className="w-16 shrink-0 text-right text-xs text-muted-foreground max-md:hidden">
        {project.targetDate ? formatDeadline(project.targetDate) : ''}
      </span>
      {project.lead ? (
        <span title={`Lead: ${project.lead.name}`}>
          <PersonAvatar name={project.lead.name} />
        </span>
      ) : (
        // Keeps the columns aligned when there is no lead.
        <span aria-label="No lead" className="size-5 shrink-0 rounded-full border border-dashed" />
      )}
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
    <Button size="sm" onClick={() => setCreating(true)}>
      <IconPlus />
      <span className="max-sm:hidden">New project</span>
    </Button>
  )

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
          <span className="font-medium">Projects</span>
        </h1>
        {projects.isSuccess && <span className="text-muted-foreground tabular-nums">{sorted.length}</span>}
        <div className="ml-auto">{newProject}</div>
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
        <ul className="flex-1 overflow-y-auto">
          {sorted.map((project) => (
            <ProjectRow key={project.id} project={project} />
          ))}
        </ul>
      )}
      <CreateProjectDialog open={creating} onOpenChange={setCreating} teamId={team?.id} />
    </>
  )
}
