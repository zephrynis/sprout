import type { AvailableIntegration, ConnectionMethod } from '@/lib/api/client'
import styles from './connections.module.css'

/** What will happen on the way to the service and back. */
export function SignInNote({ integration, method }: { integration: AvailableIntegration; method: ConnectionMethod }) {
  if (method === 'app') {
    return (
      <p className={styles.note}>
        You will sign in to {integration.name}, so Sprout knows which accounts and repositories you can reach. Then you choose the
        repositories to connect. Your own sign-in is not kept.
      </p>
    )
  }
  return integration.signInWarning ? (
    <p className={styles.note} data-tone="warning">
      {integration.signInWarning}
    </p>
  ) : (
    <p className={styles.note}>
      You will sign in at {new URL(integration.baseUrl).host} and be asked to let Sprout read your repositories. Sprout never sees
      your password.
    </p>
  )
}
