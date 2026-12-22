import type { BadgeTone } from '@/components/arc-v2/badge/badge'
import type { ProjectStatus } from '@/lib/api/client'

/** How each project status reads in Arc: a label and a soft badge tone. */
export const STATUS: Record<ProjectStatus, { label: string; tone: BadgeTone }> = {
  in_progress: { label: 'In progress', tone: 'info' },
  planned: { label: 'Planned', tone: 'neutral' },
  completed: { label: 'Completed', tone: 'success' },
  cancelled: { label: 'Cancelled', tone: 'neutral' },
}

/** Workflow order, used for menus and for sorting lists. */
export const STATUS_ORDER: ProjectStatus[] = ['in_progress', 'planned', 'completed', 'cancelled']
