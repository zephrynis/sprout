import { createFileRoute } from '@tanstack/react-router'
import { ComingSoon } from '@/components/coming-soon'

export const Route = createFileRoute('/_app/teams/$teamId/triage')({
  component: () => <ComingSoon title="Triage" />,
})
