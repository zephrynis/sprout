import { createFileRoute } from '@tanstack/react-router'
import { TeamPlaceholder } from '@/components/arc-team/team-placeholder'

export const Route = createFileRoute('/_app/teams/$teamKey/triage')({
  component: () => <TeamPlaceholder title="Triage" />,
})
