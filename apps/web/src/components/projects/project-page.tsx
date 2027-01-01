import { Search01Icon } from '@hugeicons/core-free-icons'
import { useNavigate } from '@tanstack/react-router'
import { useState } from 'react'
import { CreateIssueDialog } from '@/components/issues/create-issue-dialog'
import { EditableMarkdown } from '@/components/markdown/editable-markdown'
import { Markdown } from '@/components/markdown/markdown'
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
import type { Project } from '@/lib/api/client'
import { useIsGuest } from '@/lib/session'
import { useIssues, useProject, useSyncStatus, useUpdateProject } from '@/lib/sync'
import { ProjectIssues } from './project-issues'
import { LoadingProject } from './project-loading'
import styles from './project-page.module.css'
import { ProjectProperties } from './project-properties'
import { PublicBadge } from './public-badge'
import { ShareProject } from './share-project'

function LoadedProject({ project, onCreate }: { project: Project; onCreate: (statusId?: string) => void }) {
  const update = useUpdateProject(project.id)
  const isGuest = useIsGuest()
  const issues = useIssues({ projectId: project.id }) ?? []

  return (
    <DetailLayout
      label="Project"
      head={
        isGuest ? (
          <>
            <h1 className={detailTitle}>{project.name}</h1>
            {project.description && <Markdown breaks>{project.description}</Markdown>}
          </>
        ) : <>
          <EditableText
            value={project.name}
            onCommit={(name) => update.mutateAsync({ name })}
            label="Project name"
            required
            maxLength={60}
            className={detailTitle}
          />
          <EditableMarkdown
            startsShort
            about={project.id}
            value={project.description}
            onSave={(description) => update.mutateAsync({ description })}
            maxLength={20_000}
          />
        </>
      }
      side={
        <div className={styles.side}>
          {/* Guests read them. */}
          <fieldset disabled={isGuest} className="contents">
            <ProjectProperties project={project} issues={issues} onChange={(changes) => update.mutate(changes)} />
          </fieldset>
        </div>
      }
    >
      <ProjectIssues issues={issues} onCreate={onCreate} />
    </DetailLayout>
  )
}

/** A project's page: what it is, who leads it, how far along it is, and its issues. */
export function ProjectPage({ projectId }: { projectId: string }) {
  const project = useProject(projectId)
  const { error, retry } = useSyncStatus()
  const navigate = useNavigate()
  const [creating, setCreating] = useState<{ statusId?: string } | null>(null)
  const create = (statusId?: string) => setCreating({ statusId })
  const name = project === null ? 'Not found' : (project?.name ?? 'Project')

  let body
  if (project) {
    // Keyed so a half-typed edit never carries over to another project.
    body = <LoadedProject key={projectId} project={project} onCreate={create} />
  } else if (project === undefined && !error) {
    body = <LoadingProject />
  } else {
    body = project === null ? (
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
      <ErrorState className={detailState} title="This project could not be loaded" onRetry={retry} />
    )
  }

  return (
    <DetailPage title={name} isWide>
      <DetailHeader
        crumbs={
          <>
            <BackLink to="/projects">Projects</BackLink>
            {(project !== undefined || error) && (
              <>
                <CrumbSeparator />
                <CurrentCrumb canShrink>{name}</CurrentCrumb>
              </>
            )}
          </>
        }
      >
        {project && (
          <>
            {project.publicSince && <PublicBadge />}
            <ShareProject project={project} />
            <CreateButton label="New issue" shortcut="create" onClick={() => create()} />
          </>
        )}
      </DetailHeader>

      {body}

      {project && (
        <CreateIssueDialog
          project={project}
          open={creating !== null}
          statusId={creating?.statusId}
          onOpenChange={(open) => !open && setCreating(null)}
        />
      )}
    </DetailPage>
  )
}
