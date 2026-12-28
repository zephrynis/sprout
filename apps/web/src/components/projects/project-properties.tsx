import { UserGroupIcon } from '@hugeicons/core-free-icons'
import { useQuery } from '@tanstack/react-query'
import { StatusGlyph, countBy } from '@/components/issues/issue-meta'
import { UnassignedMark, peopleOptions } from '@/components/issues/issue-pickers'
import { TeamIcon } from '@/components/teams/team-icon'
import { Avatar } from '@/components/ui/avatar/avatar'
import { DateProperty } from '@/components/ui/date-property'
import { Icon } from '@/components/ui/lib/icons'
import { MultiMenu, NONE, PickMenu } from '@/components/ui/option-menu'
import { Property, PropertyList, PropertySection } from '@/components/ui/property'
import propertyStyles from '@/components/ui/property.module.css'
import type { Project, ProjectOverview, ProjectStatus } from '@/lib/api/client'
import { membersQuery, statusesQuery, teamsQuery, type useUpdateProject } from '@/lib/api/queries'
import { fullDate } from '@/lib/dates'
import type { Issue } from '@/lib/types'
import { STATUS, STATUS_ORDER, isProjectOverdue, percentOf } from './project-meta'
import { ProgressBar } from './project-progress'
import styles from './project-properties.module.css'

/** How many of the project's issues have each status. */
function StatusBreakdown({ issues }: { issues: Issue[] }) {
  const statuses = useQuery(statusesQuery).data ?? []
  const counts = countBy(issues, (issue) => [issue.statusId])
  return (
    <ul className={styles.breakdown} aria-label="Issues by status">
      {statuses.map(({ id, name, category }) => (
        <li key={id} className={styles.breakdownItem}>
          <StatusGlyph status={category} />
          <span className={styles.breakdownLabel}>{name}</span>
          <span className={styles.breakdownCount}>{counts[id] ?? 0}</span>
        </li>
      ))}
    </ul>
  )
}

/** How far along the project is. `issues` adds how many there are of each status. */
export function ProjectProgress({ project, issues }: { project: ProjectOverview; issues?: Issue[] }) {
  const percent = percentOf(project)
  return (
    <section className={propertyStyles.section} aria-labelledby="project-progress">
      <div className={styles.progressHead}>
        <h2 id="project-progress" className={propertyStyles.heading}>
          Progress
        </h2>
        <span className={styles.progressPercent}>{project.issueCount === 0 ? '—' : `${percent}%`}</span>
      </div>
      <ProgressBar project={project} />
      <p className={styles.progressCaption}>
        {project.issueCount === 0
          ? 'No issues yet'
          : `${project.doneCount} of ${project.issueCount} ${project.issueCount === 1 ? 'issue' : 'issues'} done`}
      </p>
      {issues && project.issueCount > 0 && <StatusBreakdown issues={issues} />}
    </section>
  )
}

/** The project's properties, each saved as soon as it is changed, and how far along it is. */
export function ProjectProperties({
  project,
  issues,
  onChange,
}: {
  project: Project
  issues: Issue[] | undefined
  onChange: (changes: Parameters<ReturnType<typeof useUpdateProject>['mutate']>[0]) => void
}) {
  const members = useQuery(membersQuery).data ?? []
  const teams = useQuery(teamsQuery).data ?? []
  const people =
    project.lead && !members.some((member) => member.id === project.lead?.id) ? [project.lead, ...members] : members
  const teamIds = project.teams.map((team) => team.id)
  const overdue = isProjectOverdue(project)
  const created = fullDate(project.createdAt)

  return (
    <>
      <PropertySection id="project-properties" title="Properties">
        <PropertyList>
          <Property label="Status">
            <PickMenu
              label="Status"
              options={STATUS_ORDER.map((status) => ({
                value: status,
                label: STATUS[status].label,
                icon: <span className={styles.statusDot} data-status={status} />,
              }))}
              value={project.status}
              onChange={(status) => status !== project.status && onChange({ status: status as ProjectStatus })}
              trigger={
                <button type="button" className={propertyStyles.button} aria-label={`Status: ${STATUS[project.status].label}`}>
                  <span className={styles.statusDot} data-status={project.status} aria-hidden="true" />
                  <span className={propertyStyles.text}>{STATUS[project.status].label}</span>
                </button>
              }
            />
          </Property>
          <Property label="Lead">
            <PickMenu
              label="Lead"
              options={peopleOptions(people).map((option) =>
                option.value === NONE ? { ...option, label: 'No lead' } : option,
              )}
              value={project.lead?.id ?? NONE}
              onChange={(id) => {
                if (id === (project.lead?.id ?? NONE)) return
                const person = people.find((member) => member.id === id)
                onChange({ lead: person ? { id: person.id, name: person.name } : null })
              }}
              trigger={
                <button type="button" className={propertyStyles.button} aria-label={`Lead: ${project.lead?.name ?? 'none'}`}>
                  {project.lead ? (
                    <Avatar name={project.lead.name} size="sm" className={propertyStyles.avatar} />
                  ) : (
                    <UnassignedMark className={propertyStyles.unassigned} />
                  )}
                  <span className={propertyStyles.text} data-muted={!project.lead || undefined}>
                    {project.lead?.name ?? 'No lead'}
                  </span>
                </button>
              }
            />
          </Property>
          <Property label="Target">
            <DateProperty
              label="Target date"
              placeholder="No target date"
              value={project.targetDate}
              overdue={overdue}
              onChange={(targetDate) => onChange({ targetDate })}
            />
          </Property>
          <Property label="Teams" align="top">
            <MultiMenu
              label="Teams"
              options={teams.map((team) => ({ value: team.id, label: team.name, icon: <TeamIcon team={team} /> }))}
              value={teamIds}
              onChange={(ids) => onChange({ teamIds: ids })}
              empty="No teams yet"
              trigger={
                <button
                  type="button"
                  className={`${propertyStyles.button} ${styles.teamsButton}`}
                  aria-label={
                    project.teams.length > 0 ? `Teams: ${project.teams.map((team) => team.name).join(', ')}` : 'Teams: none'
                  }
                >
                  {project.teams.length > 0 ? (
                    project.teams.map((team) => {
                      const full = teams.find((candidate) => candidate.id === team.id)
                      return (
                        <span key={team.id} className={styles.teamPill}>
                          {full && <TeamIcon team={full} />}
                          {team.name}
                        </span>
                      )
                    })
                  ) : (
                    <>
                      <Icon icon={UserGroupIcon} size={16} className={propertyStyles.icon} />
                      <span className={propertyStyles.text} data-muted="">
                        Add teams
                      </span>
                    </>
                  )}
                </button>
              }
            />
          </Property>
        </PropertyList>
      </PropertySection>

      <ProjectProgress project={project} issues={issues} />

      <p className={styles.created}>Created {created}</p>
    </>
  )
}
