import { useQuery } from '@tanstack/react-query'
import { createFileRoute } from '@tanstack/react-router'
import { ProjectsPage } from '@/components/projects/projects-page'
import { teamsQuery } from '@/lib/api/queries'
import { findTeam } from './teams.$teamKey'

/** Projects that belong to this team. */
export const Route = createFileRoute('/_app/teams/$teamKey/projects')({
  component: TeamProjectsPage,
})

function TeamProjectsPage() {
  const { teamKey } = Route.useParams()
  // The layout route only renders this page once the team is known to exist.
  const team = findTeam(useQuery(teamsQuery).data, teamKey)
  if (!team) return null
  return <ProjectsPage key={team.id} team={team} />
}
