import { createFileRoute } from '@tanstack/react-router'
import { UpdateSettings } from '@/components/settings/update-settings'

export const Route = createFileRoute('/_app/admin/updates')({
  component: UpdateSettings,
})
