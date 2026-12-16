import {
  IconCircleCheckFilled,
  IconCircleDashed,
  IconCircleXFilled,
  IconProgress,
  type Icon,
} from '@tabler/icons-react'
import type { Project, ProjectStatus } from '@/lib/api/client'
import { cn } from '@/lib/utils'

export const PROJECT_STATUS: Record<ProjectStatus, { label: string; icon: Icon; className: string }> = {
  planned: { label: 'Planned', icon: IconCircleDashed, className: 'text-muted-foreground' },
  in_progress: { label: 'In progress', icon: IconProgress, className: 'text-amber-400' },
  completed: { label: 'Completed', icon: IconCircleCheckFilled, className: 'text-indigo-400' },
  cancelled: { label: 'Cancelled', icon: IconCircleXFilled, className: 'text-muted-foreground' },
}

/** Workflow order, used for menus and for sorting lists. */
export const PROJECT_STATUS_ORDER: ProjectStatus[] = ['in_progress', 'planned', 'completed', 'cancelled']

/** How far along a project is: a bar, and "done of total" in words. */
export function ProjectProgress({
  project,
  className,
}: {
  project: Pick<Project, 'issueCount' | 'doneCount'>
  className?: string
}) {
  const { issueCount, doneCount } = project
  const percent = issueCount === 0 ? 0 : Math.round((doneCount / issueCount) * 100)
  return (
    <div className={cn('flex items-center gap-2 text-xs text-muted-foreground tabular-nums', className)}>
      <div
        role="progressbar"
        aria-label="Issues done"
        aria-valuemin={0}
        aria-valuemax={issueCount}
        aria-valuenow={doneCount}
        aria-valuetext={issueCount === 0 ? 'No issues yet' : `${doneCount} of ${issueCount} issues done`}
        className="h-1.5 w-20 overflow-hidden rounded-full bg-muted"
      >
        <div className="h-full rounded-full bg-indigo-400" style={{ width: `${percent}%` }} />
      </div>
      <span className="whitespace-nowrap">
        {issueCount === 0 ? 'No issues' : `${doneCount} / ${issueCount}`}
      </span>
    </div>
  )
}
