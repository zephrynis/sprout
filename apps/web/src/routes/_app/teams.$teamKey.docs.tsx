import { createFileRoute } from '@tanstack/react-router'
import { DocsPage } from '@/components/docs/docs-page'
import { useTeam } from '@/lib/sync'

/** What this team has written down. */
export const Route = createFileRoute('/_app/teams/$teamKey/docs')({
  component: TeamDocsPage,
})

function TeamDocsPage() {
  const { teamKey } = Route.useParams()
  // The layout route only renders this page once the team is known to exist.
  const team = useTeam(teamKey)
  if (!team) return null
  return <DocsPage key={team.id} team={team} />
}
