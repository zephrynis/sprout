import { useQuery } from '@tanstack/react-query'
import { ErrorState } from '@/components/ui/error-state'
import { SkeletonBlock } from '@/components/ui/skeleton-block'
import type { InstanceSettings } from '@/lib/api/client'
import { settingsQuery, useUpdateSettings } from '@/lib/api/queries'
import { adminMessageOf } from './admin-message'
import { Section } from './settings-layout'
import { Toggle } from './toggle'

/** Who can create an account on this installation, and how people sign in. */
export function SignInSettings() {
  const settings = useQuery(settingsQuery)
  const update = useUpdateSettings()
  const change = (changes: Partial<InstanceSettings>) => update.mutate(changes)

  return (
    <Section title="Sign-in and sign-up" description="Who can create an account, and how people sign in.">
      {settings.isPending ? (
        <SkeletonBlock label="Loading settings" className="h-24" />
      ) : settings.isError ? (
        <ErrorState title="Settings could not be loaded" onRetry={() => settings.refetch()} />
      ) : (
        <div className="flex flex-col gap-4 rounded-lg border p-4">
          <Toggle
            label="Allow anyone to sign up"
            description="When off, new people can only join through an invite link to a workspace."
            checked={settings.data.allowSignUp}
            disabled={update.isPending}
            onChange={(allowSignUp) => change({ allowSignUp })}
          />
          <Toggle
            label="Allow signing in with a password"
            description="When off, people must use single sign-on. Administrators can still use their password, so a broken provider cannot lock everyone out."
            checked={settings.data.allowPasswordSignIn}
            disabled={update.isPending}
            onChange={(allowPasswordSignIn) => change({ allowPasswordSignIn })}
          />
          {update.isError && (
            <p role="alert" className="text-sm text-destructive">
              {adminMessageOf(update.error, 'That setting could not be saved. Try again.')}
            </p>
          )}
        </div>
      )}
    </Section>
  )
}
