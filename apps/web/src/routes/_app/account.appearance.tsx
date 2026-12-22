import { PaintBoardIcon } from '@hugeicons/core-free-icons'
import { createFileRoute } from '@tanstack/react-router'
import { SettingsPlaceholder } from '@/components/settings/settings-layout'

export const Route = createFileRoute('/_app/account/appearance')({
  component: () => (
    <SettingsPlaceholder
      title="Appearance"
      description="The theme and how the interface looks."
      icon={PaintBoardIcon}
      state="Sprout uses a dark theme"
      detail="There are no other themes to choose from yet. Your picture is in your profile."
      link={{ to: '/account/profile', label: 'Open profile' }}
    />
  ),
})
