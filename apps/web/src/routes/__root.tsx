import type { QueryClient } from '@tanstack/react-query'
import { Link, Outlet, createRootRouteWithContext } from '@tanstack/react-router'
import { Search01Icon } from '@hugeicons/core-free-icons'
import { EmptyState } from '@/components/ui/empty-state/empty-state'
import { Icon } from '@/components/ui/lib/icons'
import { ErrorState } from '@/components/ui/states'
import { Button } from '@/components/ui/button'
import styles from '@/components/auth/auth-layout.module.css'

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
        icon={<Icon icon={Search01Icon} size={20} />}
        title="Page not found"
        description="This page does not exist, or its address has changed."
        action={
          <Button data-primary asChild variant="outline" size="sm">
            <Link to="/">Go to inbox</Link>
          </Button>
        }
      />
    </div>
  )
}
