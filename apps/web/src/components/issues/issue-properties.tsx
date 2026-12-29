import { Folder01Icon, Tag01Icon } from '@hugeicons/core-free-icons'
import { Link } from '@tanstack/react-router'
import { TeamIcon } from '@/components/teams/team-icon'
import { Avatar } from '@/components/ui/avatar/avatar'
import { DateProperty } from '@/components/ui/date-property'
import { Icon } from '@/components/ui/lib/icons'
import { MenuCreateField, MultiMenu, NONE, PickMenu } from '@/components/ui/option-menu'
import { Property, PropertyList, PropertySection } from '@/components/ui/property'
import propertyStyles from '@/components/ui/property.module.css'
import type { IssuePatch } from '@/lib/api/client'
import { useIsGuest } from '@/lib/session'
import { SHORTCUTS } from '@/lib/shortcuts'
import { readIssue, useCreateLabel, useCreateProject, useLabels, useProjects, useStatuses, useTeams } from '@/lib/sync'
import type { Issue, IssueRef, Named } from '@/lib/types'
import { AgentSection } from '@/components/agents/agent-section'
import { IssuePullRequests } from '@/components/pull-requests/issue-pull-requests'
import { useChangeIssues } from './change-issues'
import { PRIORITY_LABEL, PriorityGlyph, StatusGlyph, isOverdue } from './issue-meta'
import { UnassignedMark, peopleOptions, priorityOptions, projectOptions, statusOptions } from './issue-pickers'
import { usePeople } from './issue-fields'
import styles from './issue-properties.module.css'
import { ParentProperty } from './parent-property'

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

/** The issue's properties, each saved as soon as it is changed, and what it is related to. */
export function IssueProperties({
  issue,
  isNew,
  listClassName,
  onChange,
}: {
  issue: Issue
  /** Not saved yet, so its key is a guess. */
  isNew: boolean
  /** Lets the page lay the list out in columns. */
  listClassName?: string
  onChange: (patch: IssuePatch) => void
}) {
  const team = useTeams()?.find((candidate) => candidate.id === issue.teamId)
  const people = usePeople([issue.teamId])
  const isGuest = useIsGuest()
  const statuses = useStatuses() ?? []
  const labels = useLabels() ?? []
  const projects = useProjects() ?? []
  const createLabel = useCreateLabel()
  const createProject = useCreateProject()
  const { change } = useChangeIssues()
  const overdue = isOverdue(issue)
  const hasRelations = issue.blockedBy.length + issue.blocking.length + issue.related.length > 0

  /** Puts something new on the issue once it exists. By then the issue may have been changed, or its page left. */
  async function putOn(creating: Promise<Named>, field: string, patchOf: (now: Issue, made: Named) => IssuePatch) {
    // The menu says so if it could not be created.
    const made = await creating.catch(() => null)
    const now = made && (await readIssue(issue.id))
    if (now) change([{ issue: now, patch: patchOf(now, { id: made.id, name: made.name }) }], `${field} of ${now.key}`)
  }

  return (
    <>
      <PropertySection id="issue-properties" title="Properties">
        <PropertyList className={listClassName}>
          <Property label="Status" data-field="status">
            <PickMenu
              label={SHORTCUTS.status.label}
              shortcut="status"
              numbersFrom={1}
              options={statusOptions(statuses)}
              value={issue.statusId}
              onChange={(statusId) => statusId !== issue.statusId && onChange({ statusId })}
              trigger={
                <button type="button" className={propertyStyles.button} aria-label={`Status: ${issue.statusName}`}>
                  <StatusGlyph status={issue.status} />
                  <span className={propertyStyles.text}>{issue.statusName}</span>
                </button>
              }
            />
          </Property>
          <Property label="Priority" data-field="priority">
            <PickMenu
              label={SHORTCUTS.priority.label}
              shortcut="priority"
              numbersFrom={0}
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
          <Property label="Assignee" data-field="assignee">
            <PickMenu
              label={SHORTCUTS.assignee.label}
              shortcut="assignee"
              numbersFrom={0}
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
          <Property label="Deadline" data-field="deadline">
            <DateProperty
              label="Deadline"
              placeholder="No deadline"
              value={issue.deadline}
              overdue={overdue}
              keepOnScreen
              onChange={(deadline) => onChange({ deadline })}
            />
          </Property>
          <Property label="Labels" data-field="labels" align="top">
            <MultiMenu
              label={SHORTCUTS.labels.label}
              shortcut="labels"
              options={labels.map((label) => ({ value: label.id, label: label.name }))}
              value={issue.labels.map((label) => label.id)}
              onChange={(ids) => onChange({ labels: labels.filter((label) => ids.includes(label.id)) })}
              empty="No labels yet"
              footer={
                !isGuest && <MenuCreateField
                  placeholder="New label"
                  pending={createLabel.isPending}
                  error={createLabel.error}
                  onCreate={(name) => void putOn(createLabel.mutateAsync(name), 'labels', ({ labels }, label) => ({ labels: [...labels, label] }))}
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
          <Property label="Project" data-field="project">
            <PickMenu
              label={SHORTCUTS.project.label}
              shortcut="project"
              options={projectOptions(projects, team, issue.project?.id)}
              value={issue.project?.id ?? NONE}
              onChange={(id) => {
                if (id === (issue.project?.id ?? NONE)) return
                const project = projects.find((candidate) => candidate.id === id)
                onChange({ project: project ? { id: project.id, name: project.name } : null })
              }}
              footer={
                !isGuest && <MenuCreateField
                  placeholder="New project"
                  pending={createProject.isPending}
                  error={createProject.error}
                  // With no team, everyone would see it, also if the issue's team is private.
                  onCreate={(name) => void putOn(createProject.mutateAsync({ name, teamIds: [issue.teamId] }), 'project', (_now, project) => ({ project }))}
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
          {/* An issue that has sub-issues cannot become one. */}
          {issue.subIssueCount === 0 && <ParentProperty issue={issue} />}
          {/* Moving an issue to another team would change its key, so the team is shown, not edited. */}
          <Property label="Team">
            <span className={propertyStyles.static} title="The team is fixed once an issue is filed">
              {team ? <TeamIcon team={team} /> : null}
              <span className={propertyStyles.text}>{team?.name ?? issue.teamId}</span>
            </span>
          </Property>
        </PropertyList>
      </PropertySection>

      {!isNew && <AgentSection key={issue.id} issueKey={issue.key} />}

      <IssuePullRequests issue={issue} />

      <PropertySection id="issue-relations" title="Relations">
        {hasRelations ? (
          <div className={styles.refs}>
            <IssueRefs title="Blocked by" issues={issue.blockedBy} />
            <IssueRefs title="Blocking" issues={issue.blocking} />
            <IssueRefs title="Related" issues={issue.related} />
          </div>
        ) : (
          <p className={styles.muted}>No blockers or related issues.</p>
        )}
      </PropertySection>
    </>
  )
}
