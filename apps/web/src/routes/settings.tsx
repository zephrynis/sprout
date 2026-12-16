import { IconMailFilled, IconUserFilled } from '@tabler/icons-react'
import { createFileRoute, redirect } from '@tanstack/react-router'
import { SettingsLayout, type SettingsNavItem } from '@/components/settings/settings-layout'
import { sessionQuery } from '@/lib/api/queries'
import { useSession } from '@/lib/session'

const pages: SettingsNavItem[] = [
  { title: 'Members', to: '/settings/members', icon: IconUserFilled },
  { title: 'Invites', to: '/settings/invites', icon: IconMailFilled },
]

/** Settings for the workspace that is open. Has its own sidebar. */
export const Route = createFileRoute('/settings')({
  beforeLoad: async ({ context, location }) => {
    const session = await context.queryClient.ensureQueryData(sessionQuery)
    if (!session) throw redirect({ to: '/sign-in', search: { redirect: location.href } })
  },
  component: WorkspaceSettings,
})

function WorkspaceSettings() {
  return <SettingsLayout title="Workspace settings" subtitle={useSession()?.workspace.name} groups={[{ label: 'Workspace settings', items: pages }]} />
}
