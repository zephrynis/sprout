import { createFileRoute } from '@tanstack/react-router'
import { ArcIssuesPage } from '@/components/arc-app/arc-issues'
import { useOpenNavigation } from '@/components/arc-app/arc-shell'

export const Route = createFileRoute('/_app/issues/')({
  component: Page,
})

function Page() {
  return <ArcIssuesPage onOpenNavigation={useOpenNavigation()} />
}
