import type { QueryClient } from '@tanstack/react-query'
import { Link, Outlet, createRootRouteWithContext } from '@tanstack/react-router'
import { EmptyState, ErrorState } from '@/components/states'
import { Button } from '@/components/ui/button'
import styles from '@/components/arc-public/arc-public.module.css'

export const Route = createRootRouteWithContext<{ queryClient: QueryClient }>()({
  component: Outlet,
  notFoundComponent: NotFound,
  errorComponent: Crashed,
})

/** Last resort for an error no page handled: offer a reload instead of a blank screen. */
function Crashed() {
  return (
    <div data-arc-v2="" data-theme="dark" className={styles.standalone}>
      <ErrorState
        title="Sprout hit an unexpected error"
        description="Reloading the page usually fixes this."
        onRetry={() => window.location.reload()}
      />
    </div>
  )
}

function NotFound() {
  return (
    <div data-arc-v2="" data-theme="dark" className={styles.standalone}>
      <EmptyState
        title="Page not found"
        description="There is nothing at this address."
        action={
          <Button asChild variant="outline" size="sm">
            <Link to="/">Go to Sprout</Link>
          </Button>
        }
      />
    </div>
  )
}
