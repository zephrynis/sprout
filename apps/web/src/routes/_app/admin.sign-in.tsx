import { createFileRoute } from '@tanstack/react-router'
import { SignInSettings } from '@/components/settings/sign-in-settings'

export const Route = createFileRoute('/_app/admin/sign-in')({
  component: SignInSettings,
})
