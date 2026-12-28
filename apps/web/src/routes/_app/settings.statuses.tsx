import { createFileRoute } from '@tanstack/react-router'
import { StatusesPage } from '@/components/settings/statuses-page'

export const Route = createFileRoute('/_app/settings/statuses')({
  component: StatusesPage,
})
