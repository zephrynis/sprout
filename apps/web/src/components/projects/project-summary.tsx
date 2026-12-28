import { Calendar03Icon } from '@hugeicons/core-free-icons'
import { UnassignedMark } from '@/components/issues/issue-pickers'
import { Avatar } from '@/components/ui/avatar/avatar'
import { Badge } from '@/components/ui/badge/badge'
import { Icon } from '@/components/ui/lib/icons'
import type { ProjectOverview, ProjectStatus } from '@/lib/api/client'
import { formatDeadline } from '@/lib/dates'
import { STATUS, isProjectOverdue } from './project-meta'
import { ProgressBar } from './project-progress'
import styles from './project-summary.module.css'

function StatusBadge({ status }: { status: ProjectStatus }) {
  const meta = STATUS[status]
  return (
    <Badge tone={meta.tone} size="sm" dot pill className={styles.statusBadge} data-status={status}>
      {meta.label}
    </Badge>
  )
}

/** A one-line summary for wide panels; the properties card under it carries the same on narrow ones. */
export function ProjectSummary({ project }: { project: ProjectOverview }) {
  const overdue = isProjectOverdue(project)
  return (
    <div className={styles.summary}>
      <StatusBadge status={project.status} />
      <span className={styles.item}>
        {project.lead ? (
          <Avatar name={project.lead.name} size="sm" className={styles.avatar} />
        ) : (
          <UnassignedMark className={styles.avatar} />
        )}
        <span data-muted={!project.lead || undefined}>{project.lead?.name ?? 'No lead'}</span>
      </span>
      <span className={styles.item} data-overdue={overdue || undefined}>
        <Icon icon={Calendar03Icon} size={16} className={styles.icon} />
        <span data-muted={!project.targetDate || undefined}>
          {project.targetDate
            ? `${overdue ? 'Overdue · ' : 'Target '}${formatDeadline(project.targetDate)}`
            : 'No target date'}
        </span>
      </span>
      <span className={`${styles.item} ${styles.progress}`}>
        <ProgressBar project={project} className={styles.bar} />
        <span className={styles.count}>
          {project.issueCount === 0 ? 'No issues' : `${project.doneCount}/${project.issueCount} done`}
        </span>
      </span>
    </div>
  )
}
