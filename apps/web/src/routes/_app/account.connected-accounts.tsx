import { createFileRoute } from '@tanstack/react-router'
import { SettingsPlaceholder } from '@/components/settings/settings-layout'

export const Route = createFileRoute('/_app/account/connected-accounts')({
  component: () => (
    <SettingsPlaceholder
      title="Connected accounts"
      description="Accounts elsewhere that are linked to this one, such as a single sign-on provider or a git host."
    />
  ),
})
