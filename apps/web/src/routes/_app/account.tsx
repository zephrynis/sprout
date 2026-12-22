import {
  Settings02Icon,
  Notification02Icon,
  Link01Icon,
  PaintBoardIcon,
  Shield01Icon,
  UserIcon,
} from '@hugeicons/core-free-icons'
import { createFileRoute, redirect } from '@tanstack/react-router'
import { SettingsLayout, type SettingsNavGroup } from '@/components/settings/settings-layout'
import { sessionQuery } from '@/lib/api/queries'
import { useSession } from '@/lib/session'

const groups: SettingsNavGroup[] = [
  {
    label: 'Preferences',
    items: [
      { title: 'General', to: '/account/general', icon: Settings02Icon },
      { title: 'Appearance', to: '/account/appearance', icon: PaintBoardIcon },
      { title: 'Notifications', to: '/account/notifications', icon: Notification02Icon },
    ],
  },
  {
    label: 'Account',
    items: [
      { title: 'Profile', to: '/account/profile', icon: UserIcon },
      { title: 'Connected accounts', to: '/account/connected-accounts', icon: Link01Icon },
      { title: 'Security & access', to: '/account/security', icon: Shield01Icon },
    ],
  },
]

/** Settings for your own account, whichever workspace is open. */
export const Route = createFileRoute('/_app/account')({
  beforeLoad: async ({ context, location }) => {
    const session = await context.queryClient.ensureQueryData(sessionQuery)
    if (!session) throw redirect({ to: '/sign-in', search: { redirect: location.href } })
  },
  component: AccountSettings,
})

function AccountSettings() {
  return <SettingsLayout title="Account settings" subtitle={useSession()?.user.email} groups={groups} />
}
