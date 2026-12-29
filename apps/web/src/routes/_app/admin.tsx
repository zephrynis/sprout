import { Globe02Icon, Key01Icon, Link01Icon, LockIcon, PackageIcon, UserIcon } from '@hugeicons/core-free-icons'
import { createFileRoute, redirect } from '@tanstack/react-router'
import { SettingsLayout, type SettingsNavItem } from '@/components/settings/settings-layout'
import { sessionQuery } from '@/lib/api/queries'

const pages: SettingsNavItem[] = [
  { title: 'Sign-in and sign-up', to: '/admin/sign-in', icon: LockIcon },
  { title: 'Single sign-on', to: '/admin/single-sign-on', icon: Key01Icon },
  { title: 'Integrations', to: '/admin/integrations', icon: Link01Icon },
  { title: 'Public projects', to: '/admin/public-projects', icon: Globe02Icon },
  { title: 'People', to: '/admin/people', icon: UserIcon },
  { title: 'Updates', to: '/admin/updates', icon: PackageIcon },
]

/** Settings for the whole installation, for its administrators. */
export const Route = createFileRoute('/_app/admin')({
  beforeLoad: async ({ context, location }) => {
    const session = await context.queryClient.ensureQueryData(sessionQuery)
    if (!session) throw redirect({ to: '/sign-in', search: { redirect: location.href } })
    if (!session.isAdmin) throw redirect({ to: '/inbox' })
  },
  component: () => <SettingsLayout title="Admin settings" subtitle="This whole Sprout installation" groups={[{ label: 'Admin settings', items: pages }]} />,
})
