import { Folder01Icon, Search01Icon } from '@hugeicons/core-free-icons'
import { useQuery } from '@tanstack/react-query'
import { useNavigate } from '@tanstack/react-router'
import { useState } from 'react'
import { CreateIssueDialog } from '@/components/issues/create-issue-dialog'
import { EditableMarkdown } from '@/components/markdown/editable-markdown'
import { CreateButton } from '@/components/page/create-button'
import {
  BackLink,
  CrumbSeparator,
  CurrentCrumb,
  DetailHeader,
  DetailLayout,
  DetailPage,
  detailState,
  detailTitle,
} from '@/components/page/detail-page'
import { Button } from '@/components/ui/button/button'
import { EditableText } from '@/components/ui/editable-text'
import { EmptyState } from '@/components/ui/empty-state/empty-state'
import { ErrorState } from '@/components/ui/error-state'
import { Icon } from '@/components/ui/lib/icons'
import { NotFoundError, type Project } from '@/lib/api/client'
import { issuesQuery, projectQuery, useUpdateProject } from '@/lib/api/queries'
import { ProjectIssues } from './project-issues'
import { LoadingProject } from './project-loading'
import styles from './project-page.module.css'
import { ProjectProperties } from './project-properties'
import { ProjectSummary } from './project-summary'
import { PublicBadge } from './public-badge'
import { ShareProject } from './share-project'

function LoadedProject({ project, onCreate }: { project: Project; onCreate: (statusId?: string) => void }) {
  const update = useUpdateProject(project.id)
  // Shares its cache entry with the issue list below, so this does not fetch twice.
  const issues = useQuery(issuesQuery(undefined, project.id)).data

  return (
    <DetailLayout
      label="Project"
      head={
        <>
          <span className={styles.eyebrow}>
            <Icon icon={Folder01Icon} size={14} />
            Project
          </span>
          <EditableText
            value={project.name}
            onCommit={(name) => update.mutate({ name })}
            label="Project name"
            required
            maxLength={60}
            className={detailTitle}
          />
          <ProjectSummary project={project} />
          <EditableMarkdown value={project.description} onSave={(description) => update.mutateAsync({ description })} maxLength={20_000} />
        </>
      }
      side={
        <div className={styles.side}>
          <ProjectProperties project={project} issues={issues} onChange={(changes) => update.mutate(changes)} />
        </div>
      }
    >
      <ProjectIssues projectId={project.id} onCreate={onCreate} />
    </DetailLayout>
  )
}

/** A project's page: what it is, who leads it, how far along it is, and its issues. */
export function ProjectPage({ projectId }: { projectId: string }) {
  const project = useQuery(projectQuery(projectId))
  const navigate = useNavigate()
  const [creating, setCreating] = useState<{ statusId?: string } | null>(null)
  const create = (statusId?: string) => setCreating({ statusId })
  const missing = project.error instanceof NotFoundError
  const name = missing ? 'Not found' : (project.data?.name ?? 'Project')

  let body
  if (project.isPending) {
    body = <LoadingProject />
  } else if (project.data && !missing) {
    // Keyed so a half-typed edit never carries over to another project.
    body = <LoadedProject key={project.data.id} project={project.data} onCreate={create} />
  } else {
    body = missing ? (
      <EmptyState
        className={detailState}
        icon={<Icon icon={Search01Icon} size={20} />}
        title="Project not found"
        description="It may have been removed, or the link may be wrong."
        action={
          <Button size="sm" variant="secondary" onClick={() => void navigate({ to: '/projects' })}>
            All projects
          </Button>
        }
      />
    ) : (
      <ErrorState className={detailState} title="This project could not be loaded" onRetry={() => void project.refetch()} />
    )
  }

  return (
    <DetailPage title={name} isWide>
      <DetailHeader
        crumbs={
          <>
            <BackLink to="/projects">Projects</BackLink>
            {!project.isPending && (
              <>
                <CrumbSeparator />
                <CurrentCrumb canShrink>{name}</CurrentCrumb>
              </>
            )}
          </>
        }
      >
        {project.data && !missing && (
          <>
            {project.data.publicSince && <PublicBadge />}
            <ShareProject project={project.data} />
            <CreateButton label="New issue" onClick={() => create()} />
          </>
        )}
      </DetailHeader>

      {body}

      {project.data && !missing && (
        <CreateIssueDialog
          project={project.data}
          open={creating !== null}
          statusId={creating?.statusId}
          onOpenChange={(open) => !open && setCreating(null)}
        />
      )}
    </DetailPage>
  )
}
