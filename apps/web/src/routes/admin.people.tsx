import { createFileRoute } from '@tanstack/react-router'
import { People } from '@/components/settings/admin-sections'

export const Route = createFileRoute('/admin/people')({
  component: People,
})
