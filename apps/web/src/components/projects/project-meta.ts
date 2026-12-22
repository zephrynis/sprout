import type { BadgeTone } from '@/components/ui/badge/badge'
import type { Project, ProjectStatus } from '@/lib/api/client'
import { todayISO } from '@/lib/dates'

/** How each project status reads: a label and a soft badge tone. */
export const STATUS: Record<ProjectStatus, { label: string; tone: BadgeTone }> = {
  in_progress: { label: 'In progress', tone: 'info' },
  planned: { label: 'Planned', tone: 'neutral' },
  completed: { label: 'Completed', tone: 'success' },
  cancelled: { label: 'Cancelled', tone: 'neutral' },
}

/** Workflow order, used for menus and for sorting lists. */
export const STATUS_ORDER: ProjectStatus[] = ['in_progress', 'planned', 'completed', 'cancelled']

/** An open project past its target date. */
export function isProjectOverdue(project: Project) {
  const open = project.status === 'in_progress' || project.status === 'planned'
  return open && project.targetDate !== null && project.targetDate < todayISO()
}

/** How much of the project is done, from 0 to 100. */
export function percentOf(project: Pick<Project, 'issueCount' | 'doneCount'>) {
  return project.issueCount === 0 ? 0 : Math.round((project.doneCount / project.issueCount) * 100)
}
