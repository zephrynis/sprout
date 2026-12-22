import { createFileRoute } from '@tanstack/react-router'
import { People } from '@/components/settings/people'

export const Route = createFileRoute('/_app/admin/people')({
  component: People,
})
