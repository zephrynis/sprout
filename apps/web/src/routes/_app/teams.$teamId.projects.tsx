import { createFileRoute } from '@tanstack/react-router'
import { ComingSoon } from '@/components/coming-soon'

export const Route = createFileRoute('/_app/teams/$teamId/projects')({
  component: () => <ComingSoon title="Team projects" />,
})
