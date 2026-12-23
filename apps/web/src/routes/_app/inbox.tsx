import { createFileRoute } from '@tanstack/react-router'
import { InboxPage } from '@/components/inbox/inbox-page'
import { useOpenNavigation } from '@/components/shell/app-shell'
import { notificationsQuery } from '@/lib/api/queries'

export const Route = createFileRoute('/_app/inbox')({
  loader: ({ context, preload }) => {
    if (!preload) void context.queryClient.prefetchQuery(notificationsQuery)
  },
  component: Page,
})

function Page() {
  return <InboxPage onOpenNavigation={useOpenNavigation()} />
}
