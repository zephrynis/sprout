import { createFileRoute } from '@tanstack/react-router'
import { PublicIssuePage } from '@/components/public/public-issue-page'

export const Route = createFileRoute('/public/$projectId/$issueKey')({
  component: Page,
})

function Page() {
  const { projectId, issueKey } = Route.useParams()
  return <PublicIssuePage projectId={projectId} issueKey={issueKey} />
}
