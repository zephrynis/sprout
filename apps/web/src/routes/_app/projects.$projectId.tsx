import { createFileRoute } from '@tanstack/react-router'
import { ArcProjectDetailPage } from '@/components/arc-app/arc-project-detail'
import { useOpenNavigation } from '@/components/arc-app/arc-shell'

export const Route = createFileRoute('/_app/projects/$projectId')({
  component: Page,
})

function Page() {
  return <ArcProjectDetailPage projectId={Route.useParams().projectId} onOpenNavigation={useOpenNavigation()} />
}
