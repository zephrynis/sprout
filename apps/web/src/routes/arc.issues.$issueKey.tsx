import { createFileRoute, redirect } from '@tanstack/react-router'
import { ArcIssueDetailPage } from '@/components/arc-app/arc-issue-detail'
import { ArcShell } from '@/components/arc-app/arc-shell'
import { sessionQuery } from '@/lib/api/queries'

/**
 * Trial of the Arc UI library: one issue, opened from the Arc Issues list, in the same full-screen Arc layout.
 * Lives outside the `_app` layout so no other page changes; it guards sign-in the same way.
 */
export const Route = createFileRoute('/arc/issues/$issueKey')({
  beforeLoad: async ({ context, location }) => {
    if (!(await context.queryClient.ensureQueryData(sessionQuery))) {
      throw redirect({ to: '/sign-in', search: { redirect: location.href } })
    }
  },
  component: ArcIssueRoute,
})

function ArcIssueRoute() {
  const { issueKey } = Route.useParams()
  return (
    <ArcShell active="issues">
      {({ openNavigation }) => <ArcIssueDetailPage issueKey={issueKey} onOpenNavigation={openNavigation} />}
    </ArcShell>
  )
}
