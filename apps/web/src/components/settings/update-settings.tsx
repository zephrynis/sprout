import { useQuery } from '@tanstack/react-query'
import { ErrorState } from '@/components/ui/error-state'
import { SkeletonBlock } from '@/components/ui/skeleton-block'
import { settingsQuery, useUpdateSettings } from '@/lib/api/queries'
import { Section } from './settings-layout'
import { Toggle } from './toggle'

/** Whether administrators hear of new releases of Sprout. */
export function UpdateSettings() {
  const settings = useQuery(settingsQuery)
  const update = useUpdateSettings()
  return (
    <Section title="Updates" description="How administrators hear of new releases of Sprout.">
      {settings.isPending ? (
        <SkeletonBlock label="Loading settings" className="h-16" />
      ) : settings.isError ? (
        <ErrorState title="Settings could not be loaded" onRetry={() => settings.refetch()} />
      ) : (
        <div className="flex flex-col gap-4 rounded-lg border p-4">
          <Toggle
            label="Check for new releases"
            description="Asks GitHub about once a day, and puts a notification in the inbox of every administrator when there is a new release. Nothing is installed by itself."
            checked={settings.data.checkForReleases}
            disabled={update.isPending}
            onChange={(checkForReleases) => update.mutate({ checkForReleases })}
          />
          {update.isError && (
            <p role="alert" className="text-sm text-destructive">
              That setting could not be saved. Try again.
            </p>
          )}
        </div>
      )}
    </Section>
  )
}
