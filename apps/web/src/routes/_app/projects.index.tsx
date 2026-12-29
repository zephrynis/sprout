import { createFileRoute } from '@tanstack/react-router'
import { ProjectsPage } from '@/components/projects/projects-page'

export const Route = createFileRoute('/_app/projects/')({
  component: Page,
})

function Page() {
  return <ProjectsPage />
}
