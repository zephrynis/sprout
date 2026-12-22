import { createFileRoute } from '@tanstack/react-router'
import { SecurityPage } from '@/components/settings/security-page'

export const Route = createFileRoute('/_app/account/security')({
  component: SecurityPage,
})
