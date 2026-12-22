import { createFileRoute, redirect } from '@tanstack/react-router'
import { ProjectsPage } from '@/components/projects/projects-page'

/**
 * Every project in the workspace.
 * Arc UI trial: /projects now opens the Arc Projects screen (/arc/projects), so there is one Projects page to review.
 */
export const Route = createFileRoute('/_app/projects/')({
  beforeLoad: () => {
    throw redirect({ to: '/arc/projects', replace: true })
  },
  component: () => <ProjectsPage />,
})
