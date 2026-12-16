import {
  IconAdjustmentsFilled,
  IconBellFilled,
  IconLink,
  IconPaletteFilled,
  IconShieldLockFilled,
  IconUserFilled,
} from '@tabler/icons-react'
import { createFileRoute, redirect } from '@tanstack/react-router'
import { SettingsLayout, type SettingsNavGroup } from '@/components/settings/settings-layout'
import { sessionQuery } from '@/lib/api/queries'
import { useSession } from '@/lib/session'

const groups: SettingsNavGroup[] = [
  {
    label: 'Preferences',
    items: [
      { title: 'General', to: '/account/general', icon: IconAdjustmentsFilled },
      { title: 'Appearance', to: '/account/appearance', icon: IconPaletteFilled },
      { title: 'Notifications', to: '/account/notifications', icon: IconBellFilled },
    ],
  },
  {
    label: 'Account',
    items: [
      { title: 'Profile', to: '/account/profile', icon: IconUserFilled },
      { title: 'Connected accounts', to: '/account/connected-accounts', icon: IconLink },
      { title: 'Security & access', to: '/account/security', icon: IconShieldLockFilled },
    ],
  },
]

/** Settings for your own account, whichever workspace is open. Has its own sidebar. */
export const Route = createFileRoute('/account')({
  beforeLoad: async ({ context, location }) => {
    const session = await context.queryClient.ensureQueryData(sessionQuery)
    if (!session) throw redirect({ to: '/sign-in', search: { redirect: location.href } })
  },
  component: AccountSettings,
})

function AccountSettings() {
  return <SettingsLayout title="Account settings" subtitle={useSession()?.user.email} groups={groups} />
}
