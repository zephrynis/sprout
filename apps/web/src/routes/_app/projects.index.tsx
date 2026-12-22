import { createFileRoute } from '@tanstack/react-router'
import { ArcProjectsPage } from '@/components/arc-app/arc-projects'
import { useOpenNavigation } from '@/components/arc-app/arc-shell'

export const Route = createFileRoute('/_app/projects/')({
  component: Page,
})

function Page() {
  return <ArcProjectsPage onOpenNavigation={useOpenNavigation()} />
}
