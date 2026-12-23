import { useQuery } from '@tanstack/react-query'
import { ErrorState } from '@/components/ui/error-state'
import { SkeletonBlock } from '@/components/ui/skeleton-block'
import type { NotificationSettings } from '@/lib/api/client'
import { notificationSettingsQuery, useUpdateNotificationSettings } from '@/lib/api/queries'
import { messageOf } from './form-footer'
import { Section } from './settings-layout'
import { Toggle } from './toggle'

const PULL_REQUESTS: { key: keyof NotificationSettings; label: string; description: string }[] = [
  { key: 'pullRequestActivity', label: 'Reviews and merges', description: 'When your review is asked for, yours is reviewed, merged or closed, or one is linked to your issue.' },
  { key: 'pullRequestComments', label: 'Comments', description: 'On your pull requests, and in threads you have written in.' },
  { key: 'pullRequestChecks', label: 'Failed checks', description: 'On your pull requests, once for each push.' },
]

/** What reaches someone's inbox. */
export function NotificationsPage() {
  const settings = useQuery(notificationSettingsQuery)
  const update = useUpdateNotificationSettings()
  return (
    <>
      <Section
        title="Pull requests"
        description="What reaches your inbox. Sprout recognises you by the accounts you have connected, and never tells you about what you did yourself."
      >
        {settings.isPending ? (
          <SkeletonBlock label="Loading settings" className="h-40" />
        ) : settings.isError ? (
          <ErrorState title="Your settings could not be loaded" onRetry={() => settings.refetch()} />
        ) : (
          <div className="flex flex-col gap-4 rounded-lg border p-4">
            {PULL_REQUESTS.map(({ key, label, description }) => (
              <Toggle key={key} label={label} description={description} checked={settings.data[key]} onChange={(on) => update.mutate({ [key]: on })} />
            ))}
          </div>
        )}
        {update.isError && (
          <p role="alert" className="text-sm text-destructive">
            {messageOf(update.error, 'That could not be saved. Try again.')}
          </p>
        )}
      </Section>
      <Section title="Issues" description="You are told about assignments, comments, replies and status changes on issues you are involved in. There is nothing to set for these yet.">
        {null}
      </Section>
    </>
  )
}
