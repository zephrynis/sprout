import { Link01Icon } from '@hugeicons/core-free-icons'
import { createFileRoute } from '@tanstack/react-router'
import { SettingsPlaceholder } from '@/components/settings/settings-layout'

export const Route = createFileRoute('/_app/account/connected-accounts')({
  component: () => (
    <SettingsPlaceholder
      title="Connected accounts"
      description="Accounts elsewhere that are linked to this one."
      icon={Link01Icon}
      state="Linked accounts are not shown here yet"
      detail="Apps and API tokens that can act as you are under Security & access."
      link={{ to: '/account/security', label: 'Open Security & access' }}
    />
  ),
})
