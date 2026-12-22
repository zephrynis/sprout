import { createFileRoute, redirect } from '@tanstack/react-router'
import { ArcProjectsPage } from '@/components/arc-app/arc-projects'
import { ArcShell } from '@/components/arc-app/arc-shell'
import { sessionQuery } from '@/lib/api/queries'

/**
 * Trial of the Arc UI library: the Projects screen rebuilt around Arc, with its own full-screen layout.
 * Lives outside the `_app` layout so no other page changes; it guards sign-in the same way.
 */
export const Route = createFileRoute('/arc/projects/')({
  beforeLoad: async ({ context, location }) => {
    if (!(await context.queryClient.ensureQueryData(sessionQuery))) {
      throw redirect({ to: '/sign-in', search: { redirect: location.href } })
    }
  },
  component: () => (
    <ArcShell active="projects">
      {({ openNavigation }) => <ArcProjectsPage onOpenNavigation={openNavigation} />}
    </ArcShell>
  ),
})
