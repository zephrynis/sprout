import { Folder01Icon } from '@hugeicons/core-free-icons'
import { useQuery } from '@tanstack/react-query'
import { IssueActivity } from '@/components/issues/issue-activity'
import { ISSUE_STATUS_LABEL, PRIORITY_LABEL, PriorityGlyph, StatusGlyph, isOverdue } from '@/components/issues/issue-meta'
import styles from '@/components/issues/issue-page.module.css'
import issueStyles from '@/components/issues/issue-properties.module.css'
import { Markdown } from '@/components/markdown/markdown'
import {
  BackLink,
  CrumbSeparator,
  CurrentCrumb,
  DetailHeader,
  DetailLayout,
  DetailLoading,
  DetailPage,
  DetailSection,
  detailState,
  detailTitle,
} from '@/components/page/detail-page'
import { PullRefLine, pullRefTitle } from '@/components/pull-requests/pull-ref'
import { TeamIcon } from '@/components/teams/team-icon'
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
    <DetailLayout
      label="Issue"
      head={
        <>
          <h1 className={detailTitle}>{issue.title}</h1>
          {issue.description.trim() ? (
            <Markdown breaks>{issue.description}</Markdown>
          ) : (
            <p className={shellStyles.empty}>No description.</p>
          )}
        </>
      }
      side={
        <>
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
              <PublicProperty label="Team" icon={<TeamIcon team={issue.team} />}>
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
        </>
      }
    >
      <DetailSection id="issue-activity" title="Activity" note={comments > 0 && `${comments} ${comments === 1 ? 'comment' : 'comments'}`}>
        <IssueActivity events={issue.activity} />
      </DetailSection>
    </DetailLayout>
  )
}

/** An issue in a public project, for anyone who has its address. */
export function PublicIssuePage({ projectId, issueKey }: { projectId: string; issueKey: string }) {
  const page = useQuery(publicIssueQuery(projectId, issueKey))
  return (
    <PublicShell>
      <DetailPage title={page.data ? `${issueKey} ${page.data.issue.title}` : issueKey}>
        <DetailHeader
          crumbs={
            <>
              <BackLink to="/public/$projectId" params={{ projectId }}>
                <span className={shellStyles.backText}>{page.data?.project.name ?? 'Project'}</span>
              </BackLink>
              <CrumbSeparator />
              <CurrentCrumb>{issueKey}</CurrentCrumb>
            </>
          }
        >
          <ButtonLink to="/issues/$issueKey" params={{ issueKey }}>
            Open in Sprout
          </ButtonLink>
        </DetailHeader>
        {page.isPending ? (
          <DetailLoading label="Loading issue" />
        ) : page.isError ? (
          <PublicProblem error={page.error} onRetry={() => void page.refetch()} className={detailState} />
        ) : (
          <LoadedIssue key={page.data.issue.key} issue={page.data.issue} project={page.data.project} />
        )}
      </DetailPage>
    </PublicShell>
  )
}
