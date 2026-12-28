import { Folder01Icon, Search01Icon, Task01Icon } from '@hugeicons/core-free-icons'
import { useQuery } from '@tanstack/react-query'
import { Link } from '@tanstack/react-router'
import toolbarStyles from '@/components/issues/issue-filters.module.css'
import { useIssueFilters } from '@/components/issues/issue-filters'
import { IssueList, IssueRowLayout } from '@/components/issues/issue-list'
import listStyles from '@/components/issues/issue-list.module.css'
import { ISSUE_STATUS_LABEL, PRIORITY_LABEL, PriorityGlyph, StatusGlyph } from '@/components/issues/issue-meta'
import { UnassignedMark } from '@/components/issues/issue-pickers'
import pickerStyles from '@/components/issues/issue-pickers.module.css'
import { Markdown } from '@/components/markdown/markdown'
import issuesStyles from '@/components/projects/project-issues.module.css'
import { LoadingProject } from '@/components/projects/project-loading'
import { STATUS, isProjectOverdue } from '@/components/projects/project-meta'
import styles from '@/components/projects/project-page.module.css'
import { ProjectProgress } from '@/components/projects/project-properties'
import propertiesStyles from '@/components/projects/project-properties.module.css'
import { ProjectSummary } from '@/components/projects/project-summary'
import { TeamMark } from '@/components/teams/team-mark'
import { Avatar } from '@/components/ui/avatar/avatar'
import { Button } from '@/components/ui/button/button'
import { ButtonLink } from '@/components/ui/button-link'
import { EmptyState } from '@/components/ui/empty-state/empty-state'
import { Icon } from '@/components/ui/lib/icons'
import { Property, PropertyList, PropertySection } from '@/components/ui/property'
import propertyStyles from '@/components/ui/property.module.css'
import { SearchField } from '@/components/ui/search-field/search-field'
import type { PublicProject } from '@/lib/api/client'
import { publicProjectQuery } from '@/lib/api/queries'
import type { ListedIssue } from '@/lib/types'
import { PublicDate, PublicPerson, PublicProperty } from './public-property'
import { PublicProblem, PublicShell } from './public-shell'
import shellStyles from './public-shell.module.css'

function PublicIssueRow({ issue }: { issue: ListedIssue }) {
  return (
    <IssueRowLayout
      issue={issue}
      priority={
        <span role="img" aria-label={`Priority: ${PRIORITY_LABEL[issue.priority]}`}>
          <PriorityGlyph priority={issue.priority} />
        </span>
      }
      status={
        <span role="img" aria-label={`Status: ${ISSUE_STATUS_LABEL[issue.status]}`}>
          <StatusGlyph status={issue.status} />
        </span>
      }
      assignee={
        issue.assignee ? (
          <Avatar name={issue.assignee.name} size="sm" className={pickerStyles.avatar} />
        ) : (
          <UnassignedMark />
        )
      }
      link={
        <Link
          from="/public/$projectId/"
          to="/public/$projectId/$issueKey"
          params={{ issueKey: issue.key }}
          className={listStyles.issueTitle}
        >
          {issue.title}
        </Link>
      }
    />
  )
}

function PublicIssues({ project, issues, truncated }: Pick<PublicProject, 'project' | 'issues' | 'truncated'>) {
  const search = useIssueFilters(issues)

  let body
  if (issues.length === 0) {
    body = (
      <EmptyState
        className={issuesStyles.sectionState}
        icon={<Icon icon={Task01Icon} size={20} />}
        title="No issues yet"
        description="Nothing has been added to this project."
      />
    )
  } else if (search.visible.length === 0) {
    body = (
      <EmptyState
        className={issuesStyles.sectionState}
        icon={<Icon icon={Search01Icon} size={20} />}
        title="No issues match"
        description={`Nothing in this project matches “${search.query.trim()}”.`}
        action={
          <Button size="sm" variant="secondary" onClick={search.clearAll}>
            Clear search
          </Button>
        }
      />
    )
  } else {
    body = <IssueList issues={search.visible} heading="h3" Row={PublicIssueRow} />
  }

  return (
    <section className={issuesStyles.issues} aria-labelledby="project-issues">
      <div className={issuesStyles.issuesHead}>
        <h2 id="project-issues" className={issuesStyles.sectionTitle}>
          Issues
        </h2>
        <span className={issuesStyles.sectionCount} aria-live="polite">
          {search.narrowed ? `${search.visible.length} of ${issues.length}` : project.issueCount}
        </span>
      </div>
      {issues.length > 0 && (
        <div className={`${toolbarStyles.toolbar} ${issuesStyles.toolbar}`}>
          <div className={toolbarStyles.search}>
            <SearchField
              label="Search this project's issues"
              placeholder="Search issues"
              value={search.query}
              onValueChange={search.setQuery}
            />
          </div>
        </div>
      )}
      {body}
      {truncated && (
        <p className={shellStyles.truncated}>
          This page has {issues.length} of the {project.issueCount} issues: open ones first, then the most recently updated.
        </p>
      )}
    </section>
  )
}

function LoadedProject({ project, issues, truncated }: PublicProject) {
  return (
    <div className={styles.scroll}>
      <div className={styles.layout}>
        <section className={styles.head} aria-label="Project">
          <span className={styles.eyebrow}>
            <Icon icon={Folder01Icon} size={14} />
            Project
          </span>
          <h1 className={styles.title}>{project.name}</h1>
          <ProjectSummary project={project} />
          {project.description.trim() && <Markdown breaks>{project.description}</Markdown>}
        </section>

        <aside className={styles.side} aria-label="Project properties">
          <div className={styles.sideInner}>
            <PropertySection id="project-properties" title="Properties">
              <PropertyList>
                <PublicProperty
                  label="Status"
                  icon={<span className={propertiesStyles.statusDot} data-status={project.status} aria-hidden="true" />}
                >
                  {STATUS[project.status].label}
                </PublicProperty>
                <PublicPerson label="Lead" person={project.lead} nobody="No lead" />
                <PublicDate label="Target" date={project.targetDate} isOverdue={isProjectOverdue(project)} none="No target date" />
                {project.teams.length > 0 && (
                  <Property label="Teams" align="top">
                    <span className={`${propertyStyles.static} ${propertiesStyles.teamsButton}`}>
                      {project.teams.map((team) => (
                        <span key={team.id} className={propertiesStyles.teamPill}>
                          <TeamMark team={team} className={propertiesStyles.pillMark} />
                          {team.name}
                        </span>
                      ))}
                    </span>
                  </Property>
                )}
              </PropertyList>
            </PropertySection>
            <ProjectProgress project={project} />
          </div>
        </aside>

        <div className={styles.issuesArea}>
          <PublicIssues project={project} issues={issues} truncated={truncated} />
        </div>
      </div>
    </div>
  )
}

/** A public project, for anyone who has its address. */
export function PublicProjectPage({ projectId }: { projectId: string }) {
  const page = useQuery(publicProjectQuery(projectId))
  return (
    <PublicShell>
      <div className={styles.page}>
        <header className={styles.header}>
          <nav aria-label="Breadcrumb" className={styles.crumbs}>
            {page.isSuccess && (
              <>
                <span className={shellStyles.workspace}>{page.data.workspace.name}</span>
                <span className={styles.crumbSep} aria-hidden="true">
                  /
                </span>
                <span className={styles.crumbName} aria-current="page">
                  {page.data.project.name}
                </span>
              </>
            )}
          </nav>
          <ButtonLink to="/projects/$projectId" params={{ projectId }}>
            Open in Sprout
          </ButtonLink>
        </header>
        {page.isPending ? (
          <LoadingProject />
        ) : page.isError ? (
          <PublicProblem error={page.error} onRetry={() => void page.refetch()} className={styles.state} />
        ) : (
          <LoadedProject {...page.data} />
        )}
      </div>
    </PublicShell>
  )
}
