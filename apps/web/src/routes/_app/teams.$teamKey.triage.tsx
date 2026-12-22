import { InboxIcon } from '@hugeicons/core-free-icons'
import { createFileRoute } from '@tanstack/react-router'
import { TeamPlaceholder } from '@/components/arc-team/team-placeholder'

export const Route = createFileRoute('/_app/teams/$teamKey/triage')({
  component: () => (
    <TeamPlaceholder
      title="Triage"
      icon={InboxIcon}
      state="No triage queue yet"
      detail="New issues go straight to this team's issue list."
      link={{ to: '/teams/$teamKey/issues', label: 'View issues' }}
    />
  ),
})
