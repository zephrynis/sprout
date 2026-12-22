import { createFileRoute } from '@tanstack/react-router'
import { SettingsPlaceholder } from '@/components/settings/settings-layout'

export const Route = createFileRoute('/_app/account/notifications')({
  component: () => (
    <SettingsPlaceholder
      title="Notifications"
      description="Which activity reaches your inbox, and how you hear about it."
    />
  ),
})
