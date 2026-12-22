import { Home01Icon } from '@hugeicons/core-free-icons'
import { createFileRoute } from '@tanstack/react-router'
import { TeamPlaceholder } from '@/components/arc-team/team-placeholder'

export const Route = createFileRoute('/_app/teams/$teamKey/')({
  component: () => (
    <TeamPlaceholder
      title="Team home"
      icon={Home01Icon}
      state="No team overview yet"
      detail="This team's work is in its issues and projects."
      link={{ to: '/teams/$teamKey/issues', label: 'View issues' }}
    />
  ),
})
