import { createFileRoute } from '@tanstack/react-router'
import { ArcIssueDetailPage } from '@/components/arc-app/arc-issue-detail'
import { useOpenNavigation } from '@/components/arc-app/arc-shell'

export const Route = createFileRoute('/_app/issues/$issueKey')({
  component: Page,
})

function Page() {
  return <ArcIssueDetailPage issueKey={Route.useParams().issueKey} onOpenNavigation={useOpenNavigation()} />
}
