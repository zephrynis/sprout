import { useQuery } from '@tanstack/react-query'
import { createFileRoute, retainSearchParams } from '@tanstack/react-router'
import { ISSUE_SEARCH_KEYS, changeIssueSearch, readIssueSearch } from '@/components/issues/issue-search'
import { IssuesPage } from '@/components/issues/issues-page'
import { teamsQuery } from '@/lib/api/queries'
import { findTeam } from './teams.$teamKey'

export const Route = createFileRoute('/_app/teams/$teamKey/issues')({
  validateSearch: readIssueSearch,
  // The team's Issues tab counts as the current page only if it leads to this exact address, filters included.
  search: { middlewares: [retainSearchParams([...ISSUE_SEARCH_KEYS])] },
  component: TeamIssuesPage,
})

function TeamIssuesPage() {
  const { teamKey } = Route.useParams()
  const search = Route.useSearch()
  const navigate = Route.useNavigate()
  // The layout route only renders this page once the team is known to exist.
  const team = findTeam(useQuery(teamsQuery).data, teamKey)
  if (!team) return null
  // Keyed so nothing half-typed is carried over when moving between teams.
  return (
    <IssuesPage
      key={team.id}
      team={team}
      search={search}
      onSearch={(change) => void navigate({ search: (current) => changeIssueSearch(current, change), replace: true, resetScroll: false })}
    />
  )
}
