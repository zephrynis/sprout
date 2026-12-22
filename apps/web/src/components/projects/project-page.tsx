import {
  AlertCircleIcon,
  ArrowLeft01Icon,
  Folder01Icon,
  Menu01Icon,
  PlusSignIcon,
  Search01Icon,
} from '@hugeicons/core-free-icons'
import { useQuery } from '@tanstack/react-query'
import { Link, useNavigate } from '@tanstack/react-router'
import { useState } from 'react'
import { CreateIssueDialog } from '@/components/issues/create-issue-dialog'
import { IssueListLoading } from '@/components/issues/issue-list'
import { Button } from '@/components/ui/button/button'
import { EditableText } from '@/components/ui/editable-text'
import { EmptyState } from '@/components/ui/empty-state/empty-state'
import { Icon } from '@/components/ui/lib/icons'
import { Tooltip } from '@/components/ui/tooltip/tooltip'
import { ApiError, NotFoundError, type Project } from '@/lib/api/client'
import { issuesQuery, projectQuery, useUpdateProject } from '@/lib/api/queries'
import type { IssueStatus } from '@/lib/types'
import { ProjectIssues } from './project-issues'
import styles from './project-page.module.css'
import { ProjectProperties } from './project-properties'
import { ProjectSummary } from './project-summary'

function LoadedProject({ project, onCreate }: { project: Project; onCreate: (status?: IssueStatus) => void }) {
  const update = useUpdateProject(project.id)
  // Shares its cache entry with the issue list below, so this does not fetch twice.
  const issues = useQuery(issuesQuery(undefined, project.id)).data
  const change = (changes: Parameters<typeof update.mutate>[0]) => update.mutate(changes)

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
          <ProjectSummary project={project} />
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
            <ProjectProperties project={project} issues={issues} onChange={change} />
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
          <IssueListLoading groups={[4]} />
        </div>
      </div>
    </div>
  )
}

/** A project's page: what it is, who leads it, how far along it is, and its issues. */
export function ProjectPage({ projectId, onOpenNavigation }: { projectId: string; onOpenNavigation: () => void }) {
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
            <Button size="sm" data-primary="" className={styles.newWide} onClick={() => create()}>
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
        <CreateIssueDialog
          project={project.data}
          open={creating !== null}
          status={creating?.status}
          onOpenChange={(open) => !open && setCreating(null)}
        />
      )}
    </div>
  )
}
