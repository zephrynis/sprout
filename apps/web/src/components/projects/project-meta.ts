import type { BadgeTone } from '@/components/ui/badge/badge'
import type { ProjectOverview, ProjectStatus } from '@/lib/api/client'
import { todayISO } from '@/lib/dates'

/** How each project status reads: a label and a soft badge tone. */
export const STATUS: Record<ProjectStatus, { label: string; tone: BadgeTone }> = {
  in_progress: { label: 'In progress', tone: 'warning' },
  planned: { label: 'Planned', tone: 'neutral' },
  completed: { label: 'Completed', tone: 'success' },
  cancelled: { label: 'Cancelled', tone: 'neutral' },
}

/** Workflow order, used for menus and for sorting lists. */
export const STATUS_ORDER: ProjectStatus[] = ['in_progress', 'planned', 'completed', 'cancelled']

export const isProjectOpen = ({ status }: Pick<ProjectOverview, 'status'>) => status === 'in_progress' || status === 'planned'

/** What is being worked on first, then by name. */
export const byStatusAndName = (a: ProjectOverview, b: ProjectOverview) =>
  STATUS_ORDER.indexOf(a.status) - STATUS_ORDER.indexOf(b.status) || a.name.localeCompare(b.name)

/** An open project past its target date. */
export function isProjectOverdue(project: ProjectOverview) {
  return isProjectOpen(project) && project.targetDate !== null && project.targetDate < todayISO()
}

/** How much of the project is done, from 0 to 100. */
export function percentOf(project: Pick<ProjectOverview, 'issueCount' | 'doneCount'>) {
  return project.issueCount === 0 ? 0 : Math.round((project.doneCount / project.issueCount) * 100)
}
