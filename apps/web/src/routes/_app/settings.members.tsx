import { createFileRoute } from '@tanstack/react-router'
import { Members } from '@/components/settings/workspace-sections'

export const Route = createFileRoute('/_app/settings/members')({
  component: Members,
})
