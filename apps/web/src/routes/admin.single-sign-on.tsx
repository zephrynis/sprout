import { createFileRoute } from '@tanstack/react-router'
import { Providers } from '@/components/settings/admin-sections'

export const Route = createFileRoute('/admin/single-sign-on')({
  component: Providers,
})
