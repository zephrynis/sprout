import { createFileRoute } from '@tanstack/react-router'
import { IssuePage } from '@/components/issues/issue-page'
import { useOpenNavigation } from '@/components/shell/app-shell'

export const Route = createFileRoute('/_app/issues/$issueKey')({
  component: Page,
})

function Page() {
  return <IssuePage issueKey={Route.useParams().issueKey} onOpenNavigation={useOpenNavigation()} />
}
