import { Outlet, useLocation, createFileRoute, redirect } from '@tanstack/react-router'
import { AppShell } from '@/components/shell/app-shell'
import { sessionQuery } from '@/lib/api/queries'
import { sync } from '@/lib/sync/browser'

/** Layout for every signed-in page: the persistent shell. */
export const Route = createFileRoute('/_app')({
  beforeLoad: async ({ context, location }) => {
    if (!(await context.queryClient.ensureQueryData(sessionQuery))) {
      // Remember where the visitor was heading, so signing in can take them there.
      throw redirect({ to: '/sign-in', search: { redirect: location.href } })
    }
    sync.start()
  },
  component: AppLayout,
})

function AppLayout() {
  const path = useLocation({ select: location => location.pathname })
  const section = path.split('/')[1]
  const active = section === 'inbox' || section === 'issues' || section === 'projects' || section === 'pull-requests' ? section : undefined
  return (
    <AppShell active={active}>
      <Outlet />
    </AppShell>
  )
}
