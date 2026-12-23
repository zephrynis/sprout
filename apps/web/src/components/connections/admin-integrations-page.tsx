import { IconPlus } from '@tabler/icons-react'
import { useQuery } from '@tanstack/react-query'
import { useState } from 'react'
import { messageOf } from '@/components/settings/form-footer'
import { SettingsButton } from '@/components/settings/settings-button'
import { Section, row } from '@/components/settings/settings-layout'
import { ErrorState } from '@/components/ui/error-state'
import { SkeletonBlock } from '@/components/ui/skeleton-block'
import type { Integration, IntegrationSettings } from '@/lib/api/client'
import { integrationSettingsQuery, useDeleteIntegration, useTestIntegration } from '@/lib/api/queries'
import { AppStatus } from './app-status'
import styles from './connections.module.css'
import { GitHubAppDialog } from './github-app-dialog'
import { IntegrationDialog } from './integration-dialog'
import { Notice, type ReturnSearch, returnError } from './notice'
import { ProviderMark } from './provider-mark'

const total = ({ connections }: Integration) => connections.personal + connections.workspace

function usage({ connections: { personal, workspace } }: Integration) {
  if (personal + workspace === 0) return 'no connections'
  return [personal && `${personal} personal`, workspace && `${workspace} workspace`].filter(Boolean).join(' and ') +
    (personal + workspace === 1 ? ' connection' : ' connections')
}

/** The outside services people on this installation may connect to. */
export function AdminIntegrationsPage({ result, onDismiss }: { result: ReturnSearch; onDismiss: () => void }) {
  const settings = useQuery(integrationSettingsQuery)
  /** What is open: the add dialog, or one integration's details or GitHub App. */
  const [dialog, setDialog] = useState<{ kind: 'add' } | { kind: 'edit' | 'app'; id: string } | null>(null)
  const enabled = settings.data?.encryption.enabled ?? false
  const created = settings.data?.integrations.find(({ id }) => id === result.created)
  // Looked up by id, so an open dialog follows what is saved.
  const selected = dialog && dialog.kind !== 'add' ? settings.data?.integrations.find(({ id }) => id === dialog.id) : undefined

  return (
    <>
      {result.error && (
        <Notice tone="error" onClose={onDismiss}>
          {returnError(result.error)}
        </Notice>
      )}
      {created && (
        <Notice tone="success" onClose={onDismiss}>
          The GitHub App {created.app?.name} was created. People can now sign in to {created.name}, and workspace owners can connect
          repositories through it.
        </Notice>
      )}
      <Section
        title="Integrations"
        description="Outside services that people and workspaces here may connect to. Only administrators can add one or enter a server's address."
        action={
          enabled && (
            <SettingsButton data-primary onClick={() => setDialog({ kind: 'add' })}>
              <IconPlus />
              Add service
            </SettingsButton>
          )
        }
      >
        {settings.isPending ? (
          <SkeletonBlock label="Loading integrations" className="h-14" />
        ) : settings.isError ? (
          <ErrorState title="Integrations could not be loaded" onRetry={() => settings.refetch()} />
        ) : (
          <>
            {enabled && !settings.data.hasPublicAddress && (
              <p className={styles.note} data-tone="warning">
                Set PUBLIC_URL for the API to the address people open Sprout at, then restart it. Until then, services can only be
                connected with access tokens.
              </p>
            )}
            {enabled &&
              (settings.data.integrations.length === 0 ? (
                <p className="rounded-lg border border-dashed p-4 text-center text-sm text-muted-foreground">
                  No services yet. Add GitHub, GitLab or a Forgejo server for people to connect to.
                </p>
              ) : (
                <ul className="rounded-lg border">
                  {settings.data.integrations.map((integration) => (
                    <IntegrationRow
                      key={integration.id}
                      integration={integration}
                      hasApp={settings.data.providers.some(({ id, signIn }) => id === integration.provider && signIn === 'app')}
                      canCreateApp={settings.data.hasPublicAddress}
                      onOpen={(kind) => setDialog({ kind, id: integration.id })}
                    />
                  ))}
                </ul>
              ))}
          </>
        )}
      </Section>
      {settings.data && <EncryptionKey encryption={settings.data.encryption} />}
      {settings.data && dialog?.kind === 'add' && (
        <IntegrationDialog integration={null} settings={settings.data} onClose={() => setDialog(null)} />
      )}
      {settings.data && dialog?.kind === 'edit' && selected && (
        <IntegrationDialog key={selected.id} integration={selected} settings={settings.data} onClose={() => setDialog(null)} />
      )}
      {dialog?.kind === 'app' && selected && <GitHubAppDialog integration={selected} onClose={() => setDialog(null)} />}
    </>
  )
}

function IntegrationRow({
  integration,
  hasApp,
  canCreateApp,
  onOpen,
}: {
  integration: Integration
  /** Whether people sign in to it through an app that Sprout can create. */
  hasApp: boolean
  canCreateApp: boolean
  onOpen: (kind: 'edit' | 'app') => void
}) {
  const test = useTestIntegration()
  const remove = useDeleteIntegration()
  /** Remove was pressed once and is waiting for confirmation. */
  const [confirming, setConfirming] = useState(false)
  const signIn = hasApp
    ? integration.app
      ? `GitHub App ${integration.app.name}`
      : 'tokens only'
    : integration.clientId
      ? 'sign-in and tokens'
      : 'tokens only'

  return (
    <li className={row}>
      <ProviderMark provider={integration.provider} />
      <div className={styles.info}>
        <p className="truncate font-medium">
          {integration.name}
          {!integration.enabled && <span className="font-normal text-muted-foreground"> (off)</span>}
        </p>
        <p className="text-xs text-muted-foreground">
          {[integration.baseUrl.replace(/^https:\/\//, ''), signIn, usage(integration)].join(' · ')}
        </p>
        {confirming && total(integration) > 0 && (
          <p className={`text-xs ${styles.problem}`}>
            {total(integration) === 1 ? 'The connection to it is' : `All ${total(integration)} connections to it are`} removed too.
          </p>
        )}
        {test.data && (
          <p role="status" className={`text-xs ${test.data.ok ? 'text-muted-foreground' : 'text-destructive'}`}>
            {test.data.message}
          </p>
        )}
        {integration.enabled && !integration.actionsEnabled && (
          <p className="text-xs text-muted-foreground">
            Pull requests can only be read{integration.actionsProven ? '' : ': changing them has not been tested with a real server yet'}.
          </p>
        )}
        {(test.isError || remove.isError) && (
          <p role="alert" className="text-xs text-destructive">
            {messageOf(test.error ?? remove.error, 'That did not work. Try again.')}
          </p>
        )}
      </div>
      <div className={styles.actions}>
        {confirming ? (
          <>
            <SettingsButton
              variant="danger"
              compact
              disabled={remove.isPending}
              onClick={() => remove.mutate(integration.id, { onSettled: () => setConfirming(false) })}
            >
              Confirm remove
            </SettingsButton>
            <SettingsButton variant="ghost" compact onClick={() => setConfirming(false)}>
              Cancel
            </SettingsButton>
          </>
        ) : (
          <>
            {hasApp && canCreateApp && !integration.app && (
              <SettingsButton data-primary compact onClick={() => onOpen('app')}>
                Create GitHub App
              </SettingsButton>
            )}
            <SettingsButton compact disabled={test.isPending} onClick={() => test.mutate(integration.id)}>
              {test.isPending ? 'Testing…' : 'Test'}
            </SettingsButton>
            <SettingsButton compact onClick={() => onOpen('edit')}>
              Edit
            </SettingsButton>
            <SettingsButton
              compact
              onClick={() => {
                test.reset()
                setConfirming(true)
              }}
            >
              Remove
            </SettingsButton>
          </>
        )}
      </div>
      {integration.app && integration.enabled && <AppStatus integration={integration} />}
    </li>
  )
}

function EncryptionKey({ encryption }: { encryption: IntegrationSettings['encryption'] }) {
  return (
    <Section title="Encryption key" description="Encrypts the tokens and secrets Sprout stores, so a copy of the database does not reveal them.">
      <div className="flex flex-col gap-2 rounded-lg border p-4 text-sm">
        {encryption.enabled ? (
          <p>The key is set. Back it up separately from the database: without it, everyone has to connect their services again.</p>
        ) : (
          <>
            <p className="font-medium">No key is set, so integrations are off.</p>
            <p className="text-muted-foreground">
              Create one with <code>openssl rand -base64 32</code>, set it as <code>SPROUT_SECRET_KEY</code> for the API, and restart the
              API. Keep a copy somewhere other than your database backups.
            </p>
          </>
        )}
        {encryption.previousKey === 'in_use' && (
          <p className="text-muted-foreground">
            Some secrets still use the previous key. Restart the API to encrypt them again, and keep SPROUT_SECRET_KEY_PREVIOUS until then.
          </p>
        )}
        {encryption.previousKey === 'unused' && (
          <p className="text-muted-foreground">
            Nothing uses the previous key any more. Once every API instance has restarted, you can remove SPROUT_SECRET_KEY_PREVIOUS.
          </p>
        )}
      </div>
    </Section>
  )
}
