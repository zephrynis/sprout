import { createFileRoute } from '@tanstack/react-router'
import { IssuesPage } from '@/components/issues/issues-page'
import { useOpenNavigation } from '@/components/shell/app-shell'

export const Route = createFileRoute('/_app/issues/')({
  component: Page,
})

function Page() {
  return <IssuesPage onOpenNavigation={useOpenNavigation()} />
}
