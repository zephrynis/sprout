import { IconAlertTriangleFilled } from '@tabler/icons-react'
import { AuthButton } from '@/components/auth/auth-button'
import { usePageTitle } from '@/hooks/use-page-title'
import styles from './standalone.module.css'

/** Last resort for an error no page handled: offer a reload instead of a blank screen. */
export function CrashScreen() {
  usePageTitle('Unexpected error')
  return (
    <div className={styles.page}>
      <div role="alert" className={styles.crash}>
        <div className="flex flex-1 flex-col items-center justify-center gap-2 p-6 text-center">
          <IconAlertTriangleFilled aria-hidden="true" className="mb-1 size-8 text-muted-foreground" />
          <p className="text-sm font-medium">Sprout hit an unexpected error</p>
          <p className="max-w-sm text-sm text-muted-foreground">Reloading the page usually fixes this.</p>
          <div className="mt-2">
            <AuthButton onClick={() => window.location.reload()}>Try again</AuthButton>
          </div>
        </div>
      </div>
    </div>
  )
}
