import { createFileRoute } from '@tanstack/react-router'
import { SettingsPlaceholder } from '@/components/settings/settings-layout'

export const Route = createFileRoute('/_app/account/general')({
  component: () => (
    <SettingsPlaceholder
      title="General"
      description="How Sprout behaves for you, such as the page it opens on."
    />
  ),
})
