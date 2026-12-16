import { createFileRoute } from '@tanstack/react-router'
import { ProjectsPage } from '@/components/projects/projects-page'

/** Every project in the workspace. */
export const Route = createFileRoute('/_app/projects/')({
  component: () => <ProjectsPage />,
})
