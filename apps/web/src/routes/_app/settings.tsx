import { Link01Icon, Mail01Icon, UserIcon } from '@hugeicons/core-free-icons'
import { createFileRoute, redirect } from '@tanstack/react-router'
import { SettingsLayout, type SettingsNavItem } from '@/components/settings/settings-layout'
import { sessionQuery } from '@/lib/api/queries'
import { useSession } from '@/lib/session'

const pages: SettingsNavItem[] = [
  { title: 'Members', to: '/settings/members', icon: UserIcon },
  { title: 'Invites', to: '/settings/invites', icon: Mail01Icon },
  { title: 'Integrations', to: '/settings/integrations', icon: Link01Icon },
]

/** Settings for the workspace that is open. */
export const Route = createFileRoute('/_app/settings')({
  beforeLoad: async ({ context, location }) => {
    const session = await context.queryClient.ensureQueryData(sessionQuery)
    if (!session) throw redirect({ to: '/sign-in', search: { redirect: location.href } })
  },
  component: WorkspaceSettings,
})

function WorkspaceSettings() {
  return <SettingsLayout title="Workspace settings" subtitle={useSession()?.workspace.name} groups={[{ label: 'Workspace settings', items: pages }]} />
}
