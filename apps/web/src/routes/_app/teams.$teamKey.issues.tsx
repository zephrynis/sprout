import { useQuery } from '@tanstack/react-query'
import { createFileRoute } from '@tanstack/react-router'
import { ArcIssuesPage } from '@/components/arc-app/arc-issues'
import { teamsQuery } from '@/lib/api/queries'
import { findTeam } from './teams.$teamKey'

export const Route = createFileRoute('/_app/teams/$teamKey/issues')({
  component: TeamIssuesPage,
})

function TeamIssuesPage() {
  const { teamKey } = Route.useParams()
  // The layout route only renders this page once the team is known to exist.
  const team = findTeam(useQuery(teamsQuery).data, teamKey)
  if (!team) return null
  // Keyed so search and filters reset when moving between teams.
  return <ArcIssuesPage key={team.id} team={team} />
}
