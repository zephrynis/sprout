import { Notification02Icon } from '@hugeicons/core-free-icons'
import { createFileRoute } from '@tanstack/react-router'
import { SettingsPlaceholder } from '@/components/settings/settings-layout'

export const Route = createFileRoute('/_app/account/notifications')({
  component: () => (
    <SettingsPlaceholder
      title="Notifications"
      description="How you hear about activity."
      icon={Notification02Icon}
      state="Notifications arrive in your inbox"
      detail="You get one for assignments, comments, replies and status changes. There are no options to set yet."
      link={{ to: '/inbox', label: 'Open inbox' }}
    />
  ),
})
