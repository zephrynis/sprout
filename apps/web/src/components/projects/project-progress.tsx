import { Progress } from '@/components/ui/progress/progress'
import type { ProjectOverview } from '@/lib/api/client'
import { percentOf } from './project-meta'
import styles from './project-progress.module.css'

/** The project's progress bar: blue while open, green once everything is done or the project is completed. */
export function ProgressBar({ project, className }: { project: ProjectOverview; className?: string }) {
  return (
    <div className={[styles.progress, className].filter(Boolean).join(' ')} data-status={project.status}>
      <Progress
        value={percentOf(project)}
        label={undefined}
        aria-label="Issues done"
        aria-valuetext={
          project.issueCount === 0 ? 'No issues yet' : `${project.doneCount} of ${project.issueCount} issues done`
        }
        className={styles.bar}
      />
    </div>
  )
}
