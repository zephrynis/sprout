import { useQuery } from '@tanstack/react-query'
import { messageOf } from '@/components/settings/form-footer'
import { SettingsButton } from '@/components/settings/settings-button'
import type { Integration } from '@/lib/api/client'
import { appStatusQuery } from '@/lib/api/queries'
import styles from './connections.module.css'

/** What still has to be changed on GitHub before pull requests work fully. Says nothing when all is well. */
export function AppStatus({ integration }: { integration: Integration }) {
  const status = useQuery(appStatusQuery(integration.id))
  if (status.isPending) return null
  const again = (
    <SettingsButton compact className="mt-3" disabled={status.isFetching} onClick={() => status.refetch()}>
      {status.isFetching ? 'Checking…' : 'Check again'}
    </SettingsButton>
  )
  if (status.isError) {
    return (
      <div className={`${styles.note} w-full`} data-tone="warning">
        <p>What the app may do could not be checked. {messageOf(status.error, '')}</p>
        {again}
      </div>
    )
  }
  const { permissions, events, hasWebhook, accounts, settingsUrl } = status.data
  // Events are of no use to an app that has nowhere to send them.
  const missingEvents = hasWebhook ? events : []
  const isComplete = permissions.length === 0 && missingEvents.length === 0 && accounts.length === 0
  if (isComplete) return null
  return (
    <div className={`${styles.note} w-full`} data-tone="warning">
      {(permissions.length > 0 || missingEvents.length > 0) && (
        <>
          <p>
            This app was made before Sprout could change pull requests. Reading goes on as before. To let people act, open{' '}
            {settingsUrl ? (
              <a className={styles.link} href={settingsUrl} target="_blank" rel="noreferrer">
                the app on GitHub
              </a>
            ) : (
              'the app on GitHub'
            )}
            , go to its settings and then <strong>Permissions &amp; events</strong>, and set:
          </p>
          <ul className={styles.permissions}>
            {permissions.map((permission) => (
              <li key={permission}>{permission}</li>
            ))}
            {missingEvents.map((event) => (
              <li key={event}>Event: {event.replaceAll('_', ' ')}</li>
            ))}
          </ul>
        </>
      )}
      {accounts.length > 0 && (
        <p>
          {permissions.length > 0 ? 'After that, the' : 'The'} owner of {accounts.map(({ name }) => name ?? 'an account').join(', ')} has to approve the new
          permissions on GitHub, where the app is installed.
        </p>
      )}
      {again}
    </div>
  )
}
