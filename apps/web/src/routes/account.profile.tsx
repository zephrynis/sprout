import { createFileRoute } from '@tanstack/react-router'
import { ProfilePage } from '@/components/settings/account-sections'

export const Route = createFileRoute('/account/profile')({
  component: ProfilePage,
})
