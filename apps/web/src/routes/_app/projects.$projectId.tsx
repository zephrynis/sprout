import { createFileRoute } from '@tanstack/react-router'
import { ProjectPage } from '@/components/projects/project-page'

export const Route = createFileRoute('/_app/projects/$projectId')({
  component: Page,
})

function Page() {
  return <ProjectPage projectId={Route.useParams().projectId} />
}
