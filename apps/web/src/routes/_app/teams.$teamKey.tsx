import { useQuery } from '@tanstack/react-query'
import { Link, Outlet, createFileRoute } from '@tanstack/react-router'
import { EmptyState, ErrorState } from '@/components/states'
import { Button } from '@/components/ui/button'
import { Skeleton } from '@/components/ui/skeleton'
import type { Team } from '@/lib/api/client'
import { teamsQuery } from '@/lib/api/queries'

/** Wraps every page under `/teams/$teamKey`, so each can assume the team exists. */
export const Route = createFileRoute('/_app/teams/$teamKey')({
  component: TeamLayout,
})

/** Finds a team by the ID in its URL. IDs are upper-case, but a hand-typed lower-case URL still works. */
export function findTeam(teams: Team[] | undefined, teamKey: string) {
  return teams?.find((team) => team.key === teamKey.toUpperCase())
}

function TeamLayout() {
  const { teamKey } = Route.useParams()
  const teams = useQuery(teamsQuery)

  if (teams.isPending) {
    return (
      <div aria-busy="true" aria-label="Loading team" className="flex h-12 items-center border-b px-4">
        <Skeleton className="h-4 w-40" />
      </div>
    )
  }
  if (teams.isError) return <ErrorState onRetry={() => teams.refetch()} />
  if (!findTeam(teams.data, teamKey)) {
    return (
      <EmptyState
        title="Team not found"
        description="This team does not exist, or you no longer have access to it."
        action={
          <Button asChild variant="outline" size="sm">
            <Link to="/inbox">Go to inbox</Link>
          </Button>
        }
      />
    )
  }
  return (
    <>
      <nav aria-label="Team" className="flex shrink-0 gap-4 overflow-x-auto border-b px-4">
        {([
          ['Home', '/teams/$teamKey'],
          ['Triage', '/teams/$teamKey/triage'],
          ['Issues', '/teams/$teamKey/issues'],
          ['Projects', '/teams/$teamKey/projects'],
          ['Docs', '/teams/$teamKey/docs'],
        ] as const).map(([label, to]) => (
          <Link key={to} to={to} params={{ teamKey }} activeOptions={{ exact: true }}
            className="border-b-2 border-transparent py-3 aria-current:border-current">{label}</Link>
        ))}
      </nav>
      <Outlet />
    </>
  )
}
