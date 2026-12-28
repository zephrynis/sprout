import { ArrowLeft01Icon, Folder01Icon } from '@hugeicons/core-free-icons'
import { useQuery } from '@tanstack/react-query'
import { Link } from '@tanstack/react-router'
import { IssueActivity } from '@/components/issues/issue-activity'
import { LoadingIssue } from '@/components/issues/issue-loading'
import { ISSUE_STATUS_LABEL, PRIORITY_LABEL, PriorityGlyph, StatusGlyph, isOverdue } from '@/components/issues/issue-meta'
import styles from '@/components/issues/issue-page.module.css'
import issueStyles from '@/components/issues/issue-properties.module.css'
import { Markdown } from '@/components/markdown/markdown'
import { PullRefLine, pullRefTitle } from '@/components/pull-requests/pull-ref'
import { TeamMark } from '@/components/teams/team-mark'
import { ButtonLink } from '@/components/ui/button-link'
import { Icon } from '@/components/ui/lib/icons'
import { Property, PropertyList, PropertySection } from '@/components/ui/property'
import propertyStyles from '@/components/ui/property.module.css'
import type { PublicIssue } from '@/lib/api/client'
import { publicIssueQuery } from '@/lib/api/queries'
import type { Named } from '@/lib/types'
import { PublicDate, PublicPerson, PublicProperty } from './public-property'
import { PublicProblem, PublicShell } from './public-shell'
import shellStyles from './public-shell.module.css'

function LoadedIssue({ issue, project }: { issue: PublicIssue; project: Named }) {
  const comments = issue.activity.filter((event) => event.body).length
  return (
    <div className={styles.scroll}>
      <div className={styles.layout}>
        <section className={styles.head} aria-label="Issue">
          <h1 className={styles.title}>{issue.title}</h1>
          {issue.description.trim() ? (
            <Markdown breaks>{issue.description}</Markdown>
          ) : (
            <p className={shellStyles.empty}>No description.</p>
          )}
        </section>

        <aside className={styles.side} aria-label="Issue properties">
          <div className={styles.sideInner}>
            <PropertySection id="issue-properties" title="Properties">
              <PropertyList className={styles.properties}>
                <PublicProperty label="Status" icon={<StatusGlyph status={issue.status} />}>
                  {ISSUE_STATUS_LABEL[issue.status]}
                </PublicProperty>
                <PublicProperty label="Priority" icon={<PriorityGlyph priority={issue.priority} />} isEmpty={issue.priority === 'none'}>
                  {PRIORITY_LABEL[issue.priority]}
                </PublicProperty>
                <PublicPerson label="Assignee" person={issue.assignee} nobody="Unassigned" />
                <PublicDate label="Deadline" date={issue.deadline} isOverdue={isOverdue(issue)} none="No deadline" />
                {issue.labels.length > 0 && (
                  <Property label="Labels" align="top">
                    <span className={`${propertyStyles.static} ${issueStyles.labelsButton}`}>
                      {issue.labels.map((label) => (
                        <span key={label.id} className={issueStyles.labelPill}>
                          {label.name}
                        </span>
                      ))}
                    </span>
                  </Property>
                )}
                <PublicProperty label="Project" icon={<Icon icon={Folder01Icon} size={16} className={propertyStyles.icon} />}>
                  {project.name}
                </PublicProperty>
                <PublicProperty label="Team" icon={<TeamMark team={issue.team} />}>
                  {issue.team.name}
                </PublicProperty>
              </PropertyList>
            </PropertySection>

            {issue.pullRequests.length > 0 && (
              <PropertySection id="issue-pull-requests" title="Pull requests">
                <ul className={issueStyles.refList}>
                  {issue.pullRequests.map((pull) => (
                    <li key={pull.id}>
                      <a href={pull.url} target="_blank" rel="noopener noreferrer" className={issueStyles.ref} title={pullRefTitle(pull)}>
                        <PullRefLine pull={pull} />
                      </a>
                    </li>
                  ))}
                </ul>
              </PropertySection>
            )}
          </div>
        </aside>

        <section className={styles.activity} aria-labelledby="issue-activity">
          <div className={styles.activityHead}>
            <h2 id="issue-activity" className={styles.sectionTitle}>
              Activity
            </h2>
            {comments > 0 && (
              <span className={styles.sectionCount}>
                {comments} {comments === 1 ? 'comment' : 'comments'}
              </span>
            )}
          </div>
          <IssueActivity events={issue.activity} />
        </section>
      </div>
    </div>
  )
}

/** An issue in a public project, for anyone who has its address. */
export function PublicIssuePage({ projectId, issueKey }: { projectId: string; issueKey: string }) {
  const page = useQuery(publicIssueQuery(projectId, issueKey))
  return (
    <PublicShell>
      <div className={styles.page}>
        <header className={styles.header}>
          <nav aria-label="Breadcrumb" className={styles.crumbs}>
            <Link to="/public/$projectId" params={{ projectId }} className={styles.back}>
              <Icon icon={ArrowLeft01Icon} size={16} />
              <span className={shellStyles.backText}>{page.data?.project.name ?? 'Project'}</span>
            </Link>
            <span className={styles.crumbSep} aria-hidden="true">
              /
            </span>
            <span className={styles.crumbKey} aria-current="page">
              {issueKey}
            </span>
          </nav>
          <ButtonLink to="/issues/$issueKey" params={{ issueKey }}>
            Open in Sprout
          </ButtonLink>
        </header>
        {page.isPending ? (
          <LoadingIssue />
        ) : page.isError ? (
          <PublicProblem error={page.error} onRetry={() => void page.refetch()} className={styles.state} />
        ) : (
          <LoadedIssue key={page.data.issue.key} issue={page.data.issue} project={page.data.project} />
        )}
      </div>
    </PublicShell>
  )
}
