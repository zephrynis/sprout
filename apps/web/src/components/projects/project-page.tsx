import { IconChevronRight, IconCircleDotFilled, IconPlus } from '@tabler/icons-react'
import { useQuery } from '@tanstack/react-query'
import { Link } from '@tanstack/react-router'
import { useState } from 'react'
import { IssueList, IssueListSkeleton } from '@/components/issues/issue-list'
import { AssigneePicker, DatePicker, TeamsPicker } from '@/components/issues/property-pickers'
import { EmptyState, ErrorState, PageHeader } from '@/components/states'
import { Button } from '@/components/ui/button'
import { Skeleton } from '@/components/ui/skeleton'
import { ApiError, NotFoundError, type Project } from '@/lib/api/client'
import { issuesQuery, projectQuery, useUpdateProject } from '@/lib/api/queries'
import type { IssueStatus } from '@/lib/inbox-data'
import { useUI } from '@/stores/ui'
import { ProjectStatusPicker } from './create-project-dialog'
import { ProjectProgress } from './project-meta'

function Breadcrumb({ name }: { name?: string }) {
  return (
    <h1 className="flex min-w-0 items-center gap-1.5">
      <Link to="/projects" className="text-muted-foreground hover:text-foreground">
        Projects
      </Link>
      <IconChevronRight aria-hidden="true" className="size-3.5 shrink-0 text-muted-foreground" />
      {name === undefined ? <Skeleton className="h-3.5 w-32" /> : <span className="truncate font-medium">{name}</span>}
    </h1>
  )
}

/** One project: what it is, who leads it, how far along it is, and its issues. */
export function ProjectPage({ projectId }: { projectId: string }) {
  const project = useQuery(projectQuery(projectId))
  const openCreateIssue = useUI((state) => state.openCreateIssue)

  if (project.isPending) {
    return (
      <>
        <PageHeader>
          <Breadcrumb />
        </PageHeader>
        <div aria-busy="true" aria-label="Loading project" className="flex flex-col gap-3 p-6">
          <Skeleton className="h-7 w-64" />
          <Skeleton className="h-4 w-96 max-w-full" />
        </div>
      </>
    )
  }

  if (project.isError) {
    const missing = project.error instanceof NotFoundError
    return (
      <>
        <PageHeader>
          <Breadcrumb name={missing ? 'Not found' : 'Project'} />
        </PageHeader>
        {missing ? (
          <EmptyState
            title="This project does not exist"
            description="It may have been removed, or the link may be wrong."
            action={
              <Button asChild variant="outline" size="sm">
                <Link to="/projects">All projects</Link>
              </Button>
            }
          />
        ) : (
          <ErrorState title="The project could not be loaded" onRetry={() => project.refetch()} />
        )}
      </>
    )
  }

  const create = (status?: IssueStatus) =>
    openCreateIssue({ status, project: { id: project.data.id, name: project.data.name } })

  return (
    <>
      <PageHeader>
        <Breadcrumb name={project.data.name} />
        <div className="ml-auto">
          <Button size="sm" onClick={() => create()}>
            <IconPlus />
            <span className="max-sm:hidden">New issue</span>
          </Button>
        </div>
      </PageHeader>
      {/* Keyed so the editable fields start from the right project when moving between two. */}
      <Overview key={project.data.id} project={project.data} />
      <ProjectIssues projectId={project.data.id} onCreate={create} />
    </>
  )
}

function Overview({ project }: { project: Project }) {
  const update = useUpdateProject(project.id)
  const [name, setName] = useState(project.name)
  const [description, setDescription] = useState(project.description)

  /** Saves the name when focus leaves it; an empty name goes back to what it was. */
  function saveName() {
    const trimmed = name.trim()
    if (!trimmed) return setName(project.name)
    if (trimmed === project.name) return
    update.mutate({ name: trimmed }, { onError: () => setName(project.name) })
  }

  return (
    <div className="flex shrink-0 flex-col gap-3 border-b px-6 py-5">
      <input
        value={name}
        onChange={(event) => setName(event.target.value)}
        onBlur={saveName}
        onKeyDown={(event) => event.key === 'Enter' && event.currentTarget.blur()}
        maxLength={60}
        aria-label="Project name"
        className="bg-transparent text-xl font-semibold outline-none"
      />
      <textarea
        value={description}
        onChange={(event) => setDescription(event.target.value)}
        onBlur={() => description !== project.description && update.mutate({ description })}
        placeholder="Add a description"
        aria-label="Description"
        className="field-sizing-content max-h-48 resize-none bg-transparent text-sm outline-none placeholder:text-muted-foreground/70"
      />
      <div className="flex flex-wrap items-center gap-1.5">
        <TeamsPicker
          variant="chip"
          value={project.teams.map((team) => team.id)}
          onChange={(teamIds) => update.mutate({ teamIds })}
        />
        <ProjectStatusPicker variant="chip" value={project.status} onChange={(status) => update.mutate({ status })} />
        <AssigneePicker
          variant="chip"
          label="Lead"
          emptyLabel="No lead"
          value={project.lead}
          onChange={(lead) => update.mutate({ lead })}
        />
        <DatePicker
          variant="chip"
          label="Target date"
          emptyLabel="No target date"
          value={project.targetDate}
          onChange={(targetDate) => update.mutate({ targetDate })}
        />
        <ProjectProgress project={project} className="ml-2" />
      </div>
      {update.isError && (
        <p role="alert" className="text-sm text-destructive">
          {update.error instanceof ApiError && update.error.status === 409
            ? update.error.message
            : 'That change could not be saved. Try again.'}
        </p>
      )}
    </div>
  )
}

function ProjectIssues({
  projectId,
  onCreate,
}: {
  projectId: string
  onCreate: (status?: IssueStatus) => void
}) {
  const issues = useQuery(issuesQuery(undefined, projectId))

  if (issues.isPending) return <IssueListSkeleton />
  if (issues.isError) {
    return <ErrorState title="Issues could not be loaded" onRetry={() => issues.refetch()} />
  }
  if (issues.data.length === 0) {
    return (
      <EmptyState
        icon={IconCircleDotFilled}
        title="No issues in this project yet"
        description="Create one here, or set this project on an existing issue."
        action={
          <Button size="sm" onClick={() => onCreate()}>
            <IconPlus />
            New issue
          </Button>
        }
      />
    )
  }
  return <IssueList issues={issues.data} onCreate={onCreate} />
}
