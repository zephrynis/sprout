import { createFileRoute } from '@tanstack/react-router'
import { ProfilePage } from '@/components/settings/profile-page'

export const Route = createFileRoute('/_app/account/profile')({
  component: ProfilePage,
})
