import { createFileRoute } from '@tanstack/react-router'
import { SettingsPlaceholder } from '@/components/settings/settings-layout'

export const Route = createFileRoute('/_app/account/appearance')({
  component: () => (
    <SettingsPlaceholder
      title="Appearance"
      description="The theme and how the interface looks."
    />
  ),
})
