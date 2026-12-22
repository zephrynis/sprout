import { createFileRoute } from '@tanstack/react-router'
import { SecurityPage } from '@/components/settings/account-sections'

export const Route = createFileRoute('/_app/account/security')({
  component: SecurityPage,
})
