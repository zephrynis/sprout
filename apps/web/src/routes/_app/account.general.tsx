import { Settings02Icon } from '@hugeicons/core-free-icons'
import { createFileRoute } from '@tanstack/react-router'
import { SettingsPlaceholder } from '@/components/settings/settings-layout'

export const Route = createFileRoute('/_app/account/general')({
  component: () => (
    <SettingsPlaceholder
      title="General"
      description="How Sprout behaves for you."
      icon={Settings02Icon}
      state="No general preferences yet"
      detail="Your name, username, job title and email are in your profile."
      link={{ to: '/account/profile', label: 'Open profile' }}
    />
  ),
})
