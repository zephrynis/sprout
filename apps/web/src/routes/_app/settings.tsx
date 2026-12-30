import { AiMagicIcon, BotIcon, Link01Icon, Mail01Icon, Tag01Icon, Task01Icon, UserIcon } from '@hugeicons/core-free-icons'
import { useQuery } from '@tanstack/react-query'
import { createFileRoute, redirect } from '@tanstack/react-router'
import { SettingsLayout, type SettingsNavItem } from '@/components/settings/settings-layout'
import { agentSettingsQuery } from '@/lib/api/agents'
import { sessionQuery } from '@/lib/api/queries'
import { useSession, useViewer } from '@/lib/session'

const pages: SettingsNavItem[] = [
  { title: 'Members', to: '/settings/members', icon: UserIcon },
  { title: 'Invites', to: '/settings/invites', icon: Mail01Icon },
  { title: 'Statuses', to: '/settings/statuses', icon: Task01Icon },
  { title: 'Labels', to: '/settings/labels', icon: Tag01Icon },
  { title: 'Integrations', to: '/settings/integrations', icon: Link01Icon },
  { title: 'AI', to: '/settings/ai', icon: AiMagicIcon },
]
/** Only for owners, and only where someone has installed agents. */
const pagesWithAgents: SettingsNavItem[] = [...pages, { title: 'Agents', to: '/settings/agents', icon: BotIcon }]

/** Settings for the workspace that is open. */
export const Route = createFileRoute('/_app/settings')({
  beforeLoad: async ({ context, location }) => {
    const session = await context.queryClient.ensureQueryData(sessionQuery)
    if (!session) throw redirect({ to: '/sign-in', search: { redirect: location.href } })
  },
  component: WorkspaceSettings,
})

function WorkspaceSettings() {
  const session = useSession()
  const hasAgents = useQuery({ ...agentSettingsQuery(useViewer()), enabled: session?.role === 'owner' }).data?.isInstalled
  return (
    <SettingsLayout
      title="Workspace settings"
      subtitle={session?.workspace.name}
      groups={[{ label: 'Workspace settings', items: hasAgents ? pagesWithAgents : pages }]}
    />
  )
}
