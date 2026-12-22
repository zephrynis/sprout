import { IconPlus } from '@tabler/icons-react'
import { useQuery } from '@tanstack/react-query'
import { useState } from 'react'
import { ErrorState } from '@/components/ui/error-state'
import { SkeletonBlock } from '@/components/ui/skeleton-block'
import type { OidcProvider } from '@/lib/api/client'
import { providersQuery, useDeleteProvider, useTestProvider } from '@/lib/api/queries'
import { adminMessageOf } from './admin-message'
import { SettingsButton } from './settings-button'
import { Section, row } from './settings-layout'
import { SsoProviderDialog } from './sso-provider-dialog'

/** The installation's single sign-on providers. */
export function SsoProviders() {
  const providers = useQuery(providersQuery)
  const remove = useDeleteProvider()
  const test = useTestProvider()
  /** The provider being edited, 'new' for the add dialog, or null when closed. */
  const [editing, setEditing] = useState<OidcProvider | 'new' | null>(null)
  /** The provider whose Remove button was pressed once and is waiting for confirmation. */
  const [confirming, setConfirming] = useState<string | null>(null)

  return (
    <Section
      title="Single sign-on"
      description="Let people sign in through an identity provider that supports OpenID Connect, such as Keycloak, Authentik, Okta, Microsoft Entra ID or Google."
      action={
        <SettingsButton data-primary onClick={() => setEditing('new')}>
          <IconPlus />
          Add provider
        </SettingsButton>
      }
    >
      {providers.isPending ? (
        <SkeletonBlock label="Loading providers" className="h-12" />
      ) : providers.isError ? (
        <ErrorState title="Providers could not be loaded" onRetry={() => providers.refetch()} />
      ) : providers.data.length === 0 ? (
        <p className="rounded-lg border border-dashed p-4 text-center text-sm text-muted-foreground">
          No providers yet. People sign in with an email and password.
        </p>
      ) : (
        <ul className="rounded-lg border">
          {providers.data.map((provider) => (
            <li key={provider.id} className={row}>
              <div className="min-w-0 flex-1">
                <p className="truncate font-medium">
                  {provider.name}
                  {!provider.enabled && <span className="font-normal text-muted-foreground"> (off)</span>}
                </p>
                <p className="truncate text-xs text-muted-foreground">{provider.issuer}</p>
              </div>
              {confirming === provider.id ? (
                <>
                  <SettingsButton
                    variant="danger"
                    compact
                    disabled={remove.isPending}
                    onClick={() => remove.mutate(provider.id, { onSettled: () => setConfirming(null) })}
                  >
                    Confirm remove
                  </SettingsButton>
                  <SettingsButton variant="ghost" compact onClick={() => setConfirming(null)}>
                    Cancel
                  </SettingsButton>
                </>
              ) : (
                <>
                  <SettingsButton compact disabled={test.isPending} onClick={() => test.mutate(provider.id)}>
                    {test.isPending && test.variables === provider.id ? 'Testing…' : 'Test'}
                  </SettingsButton>
                  <SettingsButton compact onClick={() => setEditing(provider)}>
                    Edit
                  </SettingsButton>
                  <SettingsButton
                    compact
                    onClick={() => {
                      remove.reset()
                      setConfirming(provider.id)
                    }}
                  >
                    Remove
                  </SettingsButton>
                </>
              )}
            </li>
          ))}
        </ul>
      )}
      {test.data && (
        <p role="status" className={test.data.ok ? 'text-sm text-muted-foreground' : 'text-sm text-destructive'}>
          {test.data.ok ? `The provider is reachable. ${test.data.message}` : test.data.message}
        </p>
      )}
      {test.isError && (
        <p role="alert" className="text-sm text-destructive">
          The test could not be run. Try again.
        </p>
      )}
      {remove.isError && (
        <p role="alert" className="text-sm text-destructive">
          {adminMessageOf(remove.error, 'That provider could not be removed. Try again.')}
        </p>
      )}
      {editing && (
        <SsoProviderDialog
          // Keyed so the form starts fresh for each provider.
          key={editing === 'new' ? 'new' : editing.id}
          provider={editing === 'new' ? null : editing}
          onClose={() => setEditing(null)}
        />
      )}
    </Section>
  )
}
