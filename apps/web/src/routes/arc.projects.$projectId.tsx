import { createFileRoute, redirect } from '@tanstack/react-router'
import { ArcProjectDetailPage } from '@/components/arc-app/arc-project-detail'
import { ArcShell } from '@/components/arc-app/arc-shell'
import { sessionQuery } from '@/lib/api/queries'

/**
 * Trial of the Arc UI library: one project's page rebuilt around Arc, with its own full-screen layout.
 * Lives outside the `_app` layout so no other page changes; it guards sign-in the same way.
 */
export const Route = createFileRoute('/arc/projects/$projectId')({
  beforeLoad: async ({ context, location }) => {
    if (!(await context.queryClient.ensureQueryData(sessionQuery))) {
      throw redirect({ to: '/sign-in', search: { redirect: location.href } })
    }
  },
  component: ArcProjectRoute,
})

function ArcProjectRoute() {
  const { projectId } = Route.useParams()
  return (
    <ArcShell active="projects">
      {({ openNavigation }) => <ArcProjectDetailPage projectId={projectId} onOpenNavigation={openNavigation} />}
    </ArcShell>
  )
}
