import { Search01Icon } from '@hugeicons/core-free-icons'
import { useQuery } from '@tanstack/react-query'
import { useLocation, Link, Outlet, createFileRoute } from '@tanstack/react-router'
import { NavigationButton } from '@/components/arc-app/arc-shell'
import { ErrorState } from '@/components/arc-app/arc-error-state'
import { EmptyState } from '@/components/arc-v2/empty-state/empty-state'
import styles from '@/components/arc-team/arc-team.module.css'
import { Icon } from '@/components/arc-v2/lib/icons'
import { TeamIcon } from '@/components/team-icon'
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
  const path = useLocation({ select: location => location.pathname })
  const teams = useQuery(teamsQuery)

  if (!teams.data) {
    return (
      <>
        <div className="pl-4 md:hidden"><NavigationButton /></div>
        {teams.isError ? (
          <div className="m-auto w-full"><ErrorState onRetry={() => teams.refetch()} /></div>
        ) : (
          <div aria-busy="true" aria-label="Loading team" className={styles.loading}>
            <Skeleton className="h-4 w-40" />
          </div>
        )}
      </>
    )
  }
  const team = findTeam(teams.data, teamKey)
  if (!team) {
    return (
      <>
        <div className="pl-4 md:hidden"><NavigationButton /></div>
        <EmptyState
          className="m-auto"
          icon={<Icon icon={Search01Icon} size={20} />}
          title="Team not found"
          description="This team does not exist, or you no longer have access to it."
          action={
            <Button data-arc-primary asChild variant="outline" size="sm">
              <Link to="/inbox">Go to inbox</Link>
            </Button>
          }
        />
      </>
    )
  }
  return (
    <>
      <div className={styles.identity}><NavigationButton /><TeamIcon team={team} /><span className="truncate">{team.name}</span></div>
      <nav aria-label="Team" className={styles.tabs}>
        {([
          ['Home', '/teams/$teamKey'],
          ['Triage', '/teams/$teamKey/triage'],
          ['Issues', '/teams/$teamKey/issues'],
          ['Projects', '/teams/$teamKey/projects'],
          ['Docs', '/teams/$teamKey/docs'],
        ] as const).map(([label, to]) => (
          <Link key={to} to={to} params={{ teamKey }} activeOptions={{ exact: true }} className={styles.tab}>{label}</Link>
        ))}
      </nav>
      <div key={path} className={styles.outlet}><Outlet /></div>
    </>
  )
}
