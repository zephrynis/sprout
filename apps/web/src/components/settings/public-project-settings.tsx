import { useQuery } from '@tanstack/react-query'
import { ErrorState } from '@/components/ui/error-state'
import { SkeletonBlock } from '@/components/ui/skeleton-block'
import { settingsQuery, useUpdateSettings } from '@/lib/api/queries'
import { Section } from './settings-layout'
import { Toggle } from './toggle'

/** Whether projects on this installation can be opened to the internet. */
export function PublicProjectSettings() {
  const settings = useQuery(settingsQuery)
  const update = useUpdateSettings()
  return (
    <Section title="Public projects" description="Whether projects can be read without an account.">
      {settings.isPending ? (
        <SkeletonBlock label="Loading settings" className="h-16" />
      ) : settings.isError ? (
        <ErrorState title="Settings could not be loaded" onRetry={() => settings.refetch()} />
      ) : (
        <div className="flex flex-col gap-4 rounded-lg border p-4">
          <Toggle
            label="Allow public projects"
            description="Owners of a workspace can then let anyone on the internet read a project. Turning this off makes every public project private, and turning it on again does not bring them back."
            checked={settings.data.allowPublicProjects}
            disabled={update.isPending}
            onChange={(allowPublicProjects) => update.mutate({ allowPublicProjects })}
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
