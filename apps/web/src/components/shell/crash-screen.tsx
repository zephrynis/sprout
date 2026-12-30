import { IconAlertTriangleFilled } from '@tabler/icons-react'
import type { ErrorComponentProps } from '@tanstack/react-router'
import { AuthButton } from '@/components/auth/auth-button'
import { usePageTitle } from '@/hooks/use-page-title'
import { ApiError, ConnectionError } from '@/lib/api/client'
import styles from './standalone.module.css'

/** Last resort for an error no page handled: offer a reload instead of a blank screen. Also what opens without a connection when nobody is signed in. */
export function CrashScreen({ error }: ErrorComponentProps) {
  const isAway = error instanceof ApiError || error instanceof ConnectionError
  usePageTitle(isAway ? 'No connection' : 'Unexpected error')
  return (
    <div className={styles.page}>
      <div role="alert" className={styles.crash}>
        <div className="flex flex-1 flex-col items-center justify-center gap-2 p-6 text-center">
          <IconAlertTriangleFilled aria-hidden="true" className="mb-1 size-8 text-muted-foreground" />
          <p className="text-sm font-medium">{isAway ? 'Sprout cannot be reached' : 'Sprout hit an unexpected error'}</p>
          <p className="max-w-sm text-sm text-muted-foreground">
            {isAway ? 'Check your connection, then try again.' : 'Reloading the page usually fixes this.'}
          </p>
          <div className="mt-2">
            <AuthButton onClick={() => window.location.reload()}>Try again</AuthButton>
          </div>
        </div>
      </div>
    </div>
  )
}
