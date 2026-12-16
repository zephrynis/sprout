import { IconKeyFilled, IconLockFilled, IconUserFilled } from '@tabler/icons-react'
import { createFileRoute, redirect } from '@tanstack/react-router'
import { SettingsLayout, type SettingsNavItem } from '@/components/settings/settings-layout'
import { sessionQuery } from '@/lib/api/queries'

const pages: SettingsNavItem[] = [
  { title: 'Sign-in and sign-up', to: '/admin/sign-in', icon: IconLockFilled },
  { title: 'Single sign-on', to: '/admin/single-sign-on', icon: IconKeyFilled },
  { title: 'People', to: '/admin/people', icon: IconUserFilled },
]

/** Settings for the whole installation, for its administrators. Has its own sidebar. */
export const Route = createFileRoute('/admin')({
  beforeLoad: async ({ context, location }) => {
    const session = await context.queryClient.ensureQueryData(sessionQuery)
    if (!session) throw redirect({ to: '/sign-in', search: { redirect: location.href } })
    if (!session.isAdmin) throw redirect({ to: '/inbox' })
  },
  component: () => <SettingsLayout title="Admin settings" subtitle="This whole Sprout installation" groups={[{ label: 'Admin settings', items: pages }]} />,
})
