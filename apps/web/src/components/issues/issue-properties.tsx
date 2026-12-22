import {
  Folder01Icon,
  GitMergeIcon,
  GitPullRequestClosedIcon,
  GitPullRequestDraftIcon,
  GitPullRequestIcon,
  Tag01Icon,
} from '@hugeicons/core-free-icons'
import { useQuery } from '@tanstack/react-query'
import { Link } from '@tanstack/react-router'
import { TeamMark } from '@/components/teams/team-mark'
import { Avatar } from '@/components/ui/avatar/avatar'
import { DateProperty } from '@/components/ui/date-property'
import { Icon } from '@/components/ui/lib/icons'
import { MenuCreateField, MultiMenu, NONE, PickMenu } from '@/components/ui/option-menu'
import { Property, PropertyList, PropertySection } from '@/components/ui/property'
import propertyStyles from '@/components/ui/property.module.css'
import type { IssuePatch } from '@/lib/api/client'
import { labelsQuery, membersQuery, projectsQuery, teamsQuery, useCreateLabel, useCreateProject } from '@/lib/api/queries'
import type { Issue, IssueRef, IssueStatus, PullRequestRef, PullRequestState } from '@/lib/types'
import { ISSUE_STATUS_LABEL, PRIORITY_LABEL, PriorityGlyph, StatusGlyph, isOverdue } from './issue-meta'
import { UnassignedMark, peopleOptions, priorityOptions, statusOptions } from './issue-pickers'
import styles from './issue-properties.module.css'

const PR_ICON: Record<PullRequestState, typeof GitMergeIcon> = {
  draft: GitPullRequestDraftIcon,
  open: GitPullRequestIcon,
  merged: GitMergeIcon,
  closed: GitPullRequestClosedIcon,
}

function IssueRefs({ title, issues }: { title: string; issues: IssueRef[] }) {
  if (issues.length === 0) return null
  return (
    <div className={styles.refGroup}>
      <h3 className={styles.refTitle}>{title}</h3>
      <ul className={styles.refList}>
        {issues.map((ref) => (
          <li key={ref.key}>
            <Link to="/issues/$issueKey" params={{ issueKey: ref.key }} className={styles.ref} title={ref.title}>
              <StatusGlyph status={ref.status} />
              <span className={styles.refKey}>{ref.key}</span>
              <span className={styles.refText}>{ref.title}</span>
            </Link>
          </li>
        ))}
      </ul>
    </div>
  )
}

function PullRequestRefs({ pullRequests }: { pullRequests: PullRequestRef[] }) {
  if (pullRequests.length === 0) return null
  return (
    <div className={styles.refGroup}>
      <h3 className={styles.refTitle}>Pull requests</h3>
      <ul className={styles.refList}>
        {pullRequests.map((pr) => (
          <li key={`${pr.repo}#${pr.number}`}>
            <span className={styles.ref} title={`${pr.repo}: ${pr.title} (${pr.state})`}>
              <Icon icon={PR_ICON[pr.state]} size={16} className={styles.prIcon} data-pr-state={pr.state} />
              <span className={styles.refKey}>#{pr.number}</span>
              <span className={styles.refText}>{pr.title}</span>
            </span>
          </li>
        ))}
      </ul>
    </div>
  )
}

/** The issue's properties, each saved as soon as it is changed, and what it is related to. */
export function IssueProperties({
  issue,
  listClassName,
  onChange,
}: {
  issue: Issue
  /** Lets the page lay the list out in columns. */
  listClassName?: string
  onChange: (patch: IssuePatch) => void
}) {
  const team = useQuery(teamsQuery).data?.find((candidate) => candidate.id === issue.teamId)
  const members = useQuery(membersQuery).data ?? []
  const knownLabels = useQuery(labelsQuery).data ?? []
  const knownProjects = useQuery(projectsQuery).data ?? []
  const createLabel = useCreateLabel()
  const createProject = useCreateProject()

  // Values on the issue that the lists do not have (yet) are still offered, ticked.
  const people =
    issue.assignee && !members.some((member) => member.id === issue.assignee?.id) ? [issue.assignee, ...members] : members
  const labels = [...knownLabels, ...issue.labels.filter((label) => !knownLabels.some((known) => known.id === label.id))]
  const projects =
    issue.project && !knownProjects.some((project) => project.id === issue.project?.id)
      ? [issue.project, ...knownProjects]
      : knownProjects
  const overdue = isOverdue(issue)
  const hasRelations =
    issue.linkedPullRequests.length + issue.blockedBy.length + issue.blocking.length + issue.related.length > 0

  return (
    <>
      <PropertySection id="issue-properties" title="Properties">
        <PropertyList className={listClassName}>
          <Property label="Status">
            <PickMenu
              label="Status"
              options={statusOptions()}
              value={issue.status}
              onChange={(status) => status !== issue.status && onChange({ status: status as IssueStatus })}
              trigger={
                <button type="button" className={propertyStyles.button} aria-label={`Status: ${ISSUE_STATUS_LABEL[issue.status]}`}>
                  <StatusGlyph status={issue.status} />
                  <span className={propertyStyles.text}>{ISSUE_STATUS_LABEL[issue.status]}</span>
                </button>
              }
            />
          </Property>
          <Property label="Priority">
            <PickMenu
              label="Priority"
              options={priorityOptions()}
              value={issue.priority}
              onChange={(priority) =>
                priority !== issue.priority && onChange({ priority: priority as Issue['priority'] })
              }
              trigger={
                <button type="button" className={propertyStyles.button} aria-label={`Priority: ${PRIORITY_LABEL[issue.priority]}`}>
                  <PriorityGlyph priority={issue.priority} />
                  <span className={propertyStyles.text} data-muted={issue.priority === 'none' || undefined}>
                    {PRIORITY_LABEL[issue.priority]}
                  </span>
                </button>
              }
            />
          </Property>
          <Property label="Assignee">
            <PickMenu
              label="Assignee"
              options={peopleOptions(people)}
              value={issue.assignee?.id ?? NONE}
              onChange={(id) => {
                if (id === (issue.assignee?.id ?? NONE)) return
                const person = people.find((member) => member.id === id)
                onChange({ assignee: person ? { id: person.id, name: person.name } : null })
              }}
              trigger={
                <button type="button" className={propertyStyles.button} aria-label={`Assignee: ${issue.assignee?.name ?? 'Unassigned'}`}>
                  {issue.assignee ? (
                    <Avatar name={issue.assignee.name} size="sm" className={propertyStyles.avatar} />
                  ) : (
                    <UnassignedMark className={propertyStyles.unassigned} />
                  )}
                  <span className={propertyStyles.text} data-muted={!issue.assignee || undefined}>
                    {issue.assignee?.name ?? 'Unassigned'}
                  </span>
                </button>
              }
            />
          </Property>
          <Property label="Deadline">
            <DateProperty
              label="Deadline"
              placeholder="No deadline"
              value={issue.deadline}
              overdue={overdue}
              keepOnScreen
              onChange={(deadline) => onChange({ deadline })}
            />
          </Property>
          <Property label="Labels" align="top">
            <MultiMenu
              label="Labels"
              options={labels.map((label) => ({ value: label.id, label: label.name }))}
              value={issue.labels.map((label) => label.id)}
              onChange={(ids) => onChange({ labels: labels.filter((label) => ids.includes(label.id)) })}
              empty="No labels yet"
              footer={
                <MenuCreateField
                  placeholder="New label"
                  pending={createLabel.isPending}
                  error={createLabel.error}
                  // A new label goes onto the issue straight away.
                  onCreate={(name) =>
                    createLabel.mutate(name, { onSuccess: (label) => onChange({ labels: [...issue.labels, label] }) })
                  }
                />
              }
              trigger={
                <button
                  type="button"
                  className={`${propertyStyles.button} ${styles.labelsButton}`}
                  aria-label={
                    issue.labels.length > 0
                      ? `Labels: ${issue.labels.map((label) => label.name).join(', ')}`
                      : 'Labels: none'
                  }
                >
                  {issue.labels.length > 0 ? (
                    issue.labels.map((label) => (
                      <span key={label.id} className={styles.labelPill}>
                        {label.name}
                      </span>
                    ))
                  ) : (
                    <>
                      <Icon icon={Tag01Icon} size={16} className={propertyStyles.icon} />
                      <span className={propertyStyles.text} data-muted="">
                        Add labels
                      </span>
                    </>
                  )}
                </button>
              }
            />
          </Property>
          <Property label="Project">
            <PickMenu
              label="Project"
              options={[
                { value: NONE, label: 'No project' },
                ...projects.map((project) => ({
                  value: project.id,
                  label: project.name,
                  icon: <Icon icon={Folder01Icon} size={16} />,
                })),
              ]}
              value={issue.project?.id ?? NONE}
              onChange={(id) => {
                if (id === (issue.project?.id ?? NONE)) return
                const project = projects.find((candidate) => candidate.id === id)
                onChange({ project: project ? { id: project.id, name: project.name } : null })
              }}
              footer={
                <MenuCreateField
                  placeholder="New project"
                  pending={createProject.isPending}
                  error={createProject.error}
                  // A new project is chosen straight away.
                  onCreate={(name) =>
                    createProject.mutate(
                      { name },
                      { onSuccess: (project) => onChange({ project: { id: project.id, name: project.name } }) },
                    )
                  }
                />
              }
              trigger={
                <button type="button" className={propertyStyles.button} aria-label={`Project: ${issue.project?.name ?? 'none'}`}>
                  <Icon icon={Folder01Icon} size={16} className={propertyStyles.icon} />
                  <span className={propertyStyles.text} data-muted={!issue.project || undefined}>
                    {issue.project?.name ?? 'No project'}
                  </span>
                </button>
              }
            />
          </Property>
          {/* Moving an issue to another team would change its key, so the team is shown, not edited. */}
          <Property label="Team">
            <span className={propertyStyles.static} title="The team is fixed once an issue is filed">
              {team ? <TeamMark team={team} /> : null}
              <span className={propertyStyles.text}>{team?.name ?? issue.teamId}</span>
            </span>
          </Property>
        </PropertyList>
      </PropertySection>

      <PropertySection id="issue-relations" title="Relations">
        {hasRelations ? (
          <div className={styles.refs}>
            <PullRequestRefs pullRequests={issue.linkedPullRequests} />
            <IssueRefs title="Blocked by" issues={issue.blockedBy} />
            <IssueRefs title="Blocking" issues={issue.blocking} />
            <IssueRefs title="Related" issues={issue.related} />
          </div>
        ) : (
          <p className={styles.muted}>No linked pull requests, blockers or related issues.</p>
        )}
      </PropertySection>
    </>
  )
}
