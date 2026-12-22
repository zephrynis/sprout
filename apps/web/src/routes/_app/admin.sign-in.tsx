import { createFileRoute } from '@tanstack/react-router'
import { SignInSettings } from '@/components/settings/admin-sections'

export const Route = createFileRoute('/_app/admin/sign-in')({
  component: SignInSettings,
})
