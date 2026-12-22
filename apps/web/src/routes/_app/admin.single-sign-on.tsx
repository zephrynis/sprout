import { createFileRoute } from '@tanstack/react-router'
import { SsoProviders } from '@/components/settings/sso-providers'

export const Route = createFileRoute('/_app/admin/single-sign-on')({
  component: SsoProviders,
})
