import { createFileRoute } from '@tanstack/react-router'
import { PublicProjectSettings } from '@/components/settings/public-project-settings'

export const Route = createFileRoute('/_app/admin/public-projects')({
  component: PublicProjectSettings,
})
