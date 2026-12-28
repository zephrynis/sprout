import { useQuery } from '@tanstack/react-query'
import { createFileRoute } from '@tanstack/react-router'
import { TeamSettingsPage } from '@/components/teams/team-settings-page'
import { teamsQuery } from '@/lib/api/queries'
import { findTeam } from './teams.$teamKey'

export const Route = createFileRoute('/_app/teams/$teamKey/settings')({
  component: function Page() {
    const { teamKey } = Route.useParams()
    // The layout route only renders this page once the team is known to exist.
    const team = findTeam(useQuery(teamsQuery).data, teamKey)
    if (!team) return null
    return <TeamSettingsPage key={team.id} team={team} />
  },
})
