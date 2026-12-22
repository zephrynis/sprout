import { Outlet, useLocation, createFileRoute, redirect } from '@tanstack/react-router'
import { ArcShell } from '@/components/arc-app/arc-shell'
import { CreateIssueDialog } from '@/components/issues/create-issue-dialog'
import { sessionQuery } from '@/lib/api/queries'

/** Layout for every signed-in page: the sidebar, the app-wide bar and app-wide dialogs. */
export const Route = createFileRoute('/_app')({
  beforeLoad: async ({ context, location }) => {
    if (!(await context.queryClient.ensureQueryData(sessionQuery))) {
      // Remember where the visitor was heading, so signing in can take them there.
      throw redirect({ to: '/sign-in', search: { redirect: location.href } })
    }
  },
  component: AppLayout,
})

function AppLayout() {
  const path = useLocation({ select: location => location.pathname })
  const section = path.split('/')[1]
  const active = section === 'inbox' || section === 'issues' || section === 'projects' ? section : undefined
  return (
    <ArcShell active={active}>
      <Outlet />
      <CreateIssueDialog />
    </ArcShell>
  )
}
