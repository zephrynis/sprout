import { createFileRoute } from '@tanstack/react-router'
import { InboxPage } from '@/components/inbox/inbox-page'
import { useOpenNavigation } from '@/components/shell/app-shell'

export const Route = createFileRoute('/_app/inbox')({
  component: Page,
})

function Page() {
  return <InboxPage onOpenNavigation={useOpenNavigation()} />
}
