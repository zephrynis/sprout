import { createFileRoute } from '@tanstack/react-router'
import { ArcInboxPage } from '@/components/arc-app/arc-inbox'
import { useOpenNavigation } from '@/components/arc-app/arc-shell'

export const Route = createFileRoute('/_app/inbox')({
  component: Page,
})

function Page() {
  return <ArcInboxPage onOpenNavigation={useOpenNavigation()} />
}
