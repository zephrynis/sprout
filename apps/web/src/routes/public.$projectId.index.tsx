import { createFileRoute } from '@tanstack/react-router'
import { PublicProjectPage } from '@/components/public/public-project-page'

export const Route = createFileRoute('/public/$projectId/')({
  component: Page,
})

function Page() {
  return <PublicProjectPage projectId={Route.useParams().projectId} />
}
