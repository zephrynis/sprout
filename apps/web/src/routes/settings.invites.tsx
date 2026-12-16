import { createFileRoute } from '@tanstack/react-router'
import { Invites } from '@/components/settings/workspace-sections'

export const Route = createFileRoute('/settings/invites')({
  component: Invites,
})
