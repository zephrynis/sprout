import { useQuery } from '@tanstack/react-query'
import { Link, Outlet, createFileRoute } from '@tanstack/react-router'
import { EmptyState, ErrorState } from '@/components/states'
import { Button } from '@/components/ui/button'
import { Skeleton } from '@/components/ui/skeleton'
import { teamsQuery } from '@/lib/api/queries'

/** Wraps every page under `/teams/$teamId`, so each can assume the team exists. */
export const Route = createFileRoute('/_app/teams/$teamId')({
  component: TeamLayout,
})

function TeamLayout() {
  const { teamId } = Route.useParams()
  const teams = useQuery(teamsQuery)

  if (teams.isPending) {
    return (
      <div aria-busy="true" aria-label="Loading team" className="flex h-12 items-center border-b px-4">
        <Skeleton className="h-4 w-40" />
      </div>
    )
  }
  if (teams.isError) return <ErrorState onRetry={() => teams.refetch()} />
  if (!teams.data.some((team) => team.id === teamId)) {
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
  return <Outlet />
}
