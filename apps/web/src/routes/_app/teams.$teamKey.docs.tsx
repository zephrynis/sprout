import { Book02Icon } from '@hugeicons/core-free-icons'
import { createFileRoute } from '@tanstack/react-router'
import { TeamPlaceholder } from '@/components/arc-team/team-placeholder'

export const Route = createFileRoute('/_app/teams/$teamKey/docs')({
  component: () => (
    <TeamPlaceholder
      title="Docs"
      icon={Book02Icon}
      state="No team docs yet"
      detail="For now, project descriptions are the place for longer notes."
      link={{ to: '/teams/$teamKey/projects', label: 'View projects' }}
    />
  ),
})
