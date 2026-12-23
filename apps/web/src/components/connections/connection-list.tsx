import { useQuery } from '@tanstack/react-query'
import { useState } from 'react'
import { messageOf } from '@/components/settings/form-footer'
import { SettingsButton } from '@/components/settings/settings-button'
import { Section, row } from '@/components/settings/settings-layout'
import { ErrorState } from '@/components/ui/error-state'
import { SkeletonBlock } from '@/components/ui/skeleton-block'
import type { AvailableIntegration, Connection, ConnectionOwner, ConnectionSummary } from '@/lib/api/client'
import { availableIntegrationsQuery, connectionsQuery, useDisconnect, useTestConnection } from '@/lib/api/queries'
import { ago, fullDate } from '@/lib/dates'
import { ConnectDialog } from './connect-dialog'
import { ConnectionStatus } from './connection-status'
import styles from './connections.module.css'
import { EditConnectionDialog } from './edit-connection-dialog'
import { Notice } from './notice'
import { ProviderMark } from './provider-mark'
import { RepositoriesDialog } from './repositories-dialog'
import { ShowPullRequestsDialog } from './shown-repositories'

type Listed = ConnectionSummary & Partial<Connection>

const host = (address: string) => new URL(address).host

/** The services connected to a person or a workspace, and those that can still be added. */
export function ConnectionList({
  owner,
  canManage,
  title,
  description,
}: {
  owner: ConnectionOwner
  canManage: boolean
  title: string
  description: string
}) {
  const connections = useQuery(connectionsQuery(owner))
  const available = useQuery(availableIntegrationsQuery)
  const [connecting, setConnecting] = useState<AvailableIntegration | null>(null)
  /** Where to finish by hand after disconnecting, when the service could not be told. */
  const [removed, setRemoved] = useState<{ name: string; manageUrl: string } | null>(null)

  const usable = available.data?.integrations.filter((integration) => integration.methods[owner].length > 0) ?? []

  return (
    <>
      <Section title={title} description={description}>
        {removed && (
          <Notice tone="success" onClose={() => setRemoved(null)}>
            {removed.name} was disconnected and its credentials were deleted here. They may still work at the service: you can{' '}
            <a className={styles.link} href={removed.manageUrl} target="_blank" rel="noreferrer">
              remove them there
            </a>{' '}
            too.
          </Notice>
        )}
        {connections.isPending ? (
          <SkeletonBlock label="Loading connections" className="h-14" />
        ) : connections.isError ? (
          <ErrorState title="Connections could not be loaded" onRetry={() => connections.refetch()} />
        ) : connections.data.length === 0 ? (
          <p className="rounded-lg border border-dashed p-4 text-center text-sm text-muted-foreground">
            {owner === 'personal' ? 'You have not connected any services.' : 'This workspace has no connected services.'}
          </p>
        ) : (
          <ul className="rounded-lg border">
            {connections.data.map((connection) => (
              <ConnectionRow
                key={connection.id}
                connection={connection}
                owner={owner}
                canManage={canManage}
                integration={usable.find((integration) => integration.id === connection.integration.id)}
                onRemoved={(manageUrl) => setRemoved(manageUrl ? { name: connection.name, manageUrl } : null)}
              />
            ))}
          </ul>
        )}
      </Section>

      {canManage && (
        <Section title="Add a service" description={
            owner === 'personal'
              ? 'Sprout acts there only when you press a button, and only as you. Your credentials are stored encrypted and never shown again.'
              : 'Sprout only reads through these connections. Their credentials are stored encrypted and never shown again.'
          }>
          {available.isPending ? (
            <SkeletonBlock label="Loading services" className="h-14" />
          ) : available.isError ? (
            <ErrorState title="Services could not be loaded" onRetry={() => available.refetch()} />
          ) : usable.length === 0 ? (
            <p className="rounded-lg border border-dashed p-4 text-center text-sm text-muted-foreground">
              {available.data.enabled
                ? 'No services are available yet. An administrator can add them in Admin settings, under Integrations.'
                : 'Connecting services is turned off on this installation.'}
            </p>
          ) : (
            <ul className="rounded-lg border">
              {usable.map((integration) => (
                <li key={integration.id} className={row}>
                  <ProviderMark provider={integration.provider} />
                  <div className="min-w-0 flex-1">
                    <p className="truncate font-medium">{integration.name}</p>
                    <p className="truncate text-xs text-muted-foreground">{host(integration.baseUrl)}</p>
                  </div>
                  <SettingsButton compact onClick={() => setConnecting(integration)} aria-label={`Connect ${integration.name}`}>
                    Connect
                  </SettingsButton>
                </li>
              ))}
            </ul>
          )}
        </Section>
      )}
      {connecting && <ConnectDialog integration={connecting} owner={owner} onClose={() => setConnecting(null)} />}
    </>
  )
}

function ConnectionRow({
  connection,
  owner,
  canManage,
  integration,
  onRemoved,
}: {
  connection: Listed
  owner: ConnectionOwner
  canManage: boolean
  /** Missing while the service is turned off. */
  integration: AvailableIntegration | undefined
  onRemoved: (manageUrl: string | null) => void
}) {
  const test = useTestConnection()
  const disconnect = useDisconnect()
  const [dialog, setDialog] = useState<'edit' | 'repositories' | 'pulls' | null>(null)
  /** Disconnect was pressed once and is waiting for confirmation. */
  const [confirming, setConfirming] = useState(false)

  const facts = [
    connection.integration.name !== connection.name && connection.integration.name,
    connection.accountName && connection.accountName !== connection.name && connection.accountName,
    connection.repositoryCount && `${connection.repositoryCount} ${connection.repositoryCount === 1 ? 'repository' : 'repositories'}`,
    connection.access === 'identify' && 'only says who you are',
    canManage && (connection.lastUsedAt ? `last used ${ago(connection.lastUsedAt)}` : 'not used yet'),
    connection.expiresAt && `token ends ${fullDate(connection.expiresAt)}`,
    owner === 'workspace' && connection.createdBy && `added by ${connection.createdBy}`,
  ].filter(Boolean)

  return (
    <li className={row}>
      <ProviderMark provider={connection.integration.provider} />
      <div className={styles.info}>
        <div className={styles.title}>
          <p className="truncate font-medium">{connection.name}</p>
          <ConnectionStatus connection={connection} />
        </div>
        <p className="text-xs text-muted-foreground">{facts.join(' · ')}</p>
        {connection.status !== 'active' && connection.lastError && (
          <p className={`text-xs ${styles.problem}`}>
            {connection.lastError}
            {connection.lastCheckedAt && ` Checked ${ago(connection.lastCheckedAt)}.`}
          </p>
        )}
        {(test.isError || disconnect.isError) && (
          <p role="alert" className="text-xs text-destructive">
            {messageOf(test.error ?? disconnect.error, 'That did not work. Try again.')}
          </p>
        )}
      </div>
      {canManage && (
        <div className={styles.actions}>
          {confirming ? (
            <>
              <SettingsButton
                variant="danger"
                compact
                disabled={disconnect.isPending}
                onClick={() =>
                  // A promise rather than mutate's callbacks, which are dropped once this row has gone from the list.
                  disconnect.mutateAsync(connection.id).then(
                    (result) => onRemoved(result.manageUrl),
                    () => setConfirming(false),
                  )
                }
              >
                {disconnect.isPending ? 'Disconnecting…' : 'Confirm disconnect'}
              </SettingsButton>
              <SettingsButton variant="ghost" compact disabled={disconnect.isPending} onClick={() => setConfirming(false)}>
                Cancel
              </SettingsButton>
            </>
          ) : (
            <>
              {integration &&
                (connection.status === 'expired' ? (
                  <SettingsButton data-primary compact onClick={() => setDialog('edit')}>
                    Reconnect
                  </SettingsButton>
                ) : (
                  <>
                    {owner === 'workspace' && (
                      <SettingsButton compact onClick={() => setDialog('pulls')}>
                        Pull requests
                      </SettingsButton>
                    )}
                    <SettingsButton compact onClick={() => setDialog('repositories')}>
                      Repositories
                    </SettingsButton>
                  </>
                ))}
              {integration && (
                <SettingsButton compact disabled={test.isPending} onClick={() => test.mutate(connection.id)}>
                  {test.isPending ? 'Testing…' : 'Test'}
                </SettingsButton>
              )}
              {integration && connection.status !== 'expired' && (
                <SettingsButton compact onClick={() => setDialog('edit')}>
                  Edit
                </SettingsButton>
              )}
              <SettingsButton compact onClick={() => setConfirming(true)}>
                Disconnect
              </SettingsButton>
            </>
          )}
        </div>
      )}
      {confirming && owner === 'workspace' && (
        <p className={`w-full text-xs ${styles.problem}`}>The pull requests shown through it are removed from this workspace too.</p>
      )}
      {dialog === 'pulls' && <ShowPullRequestsDialog connection={connection} onClose={() => setDialog(null)} />}
      {dialog === 'repositories' && <RepositoriesDialog connection={connection} onClose={() => setDialog(null)} />}
      {dialog === 'edit' && integration && (
        <EditConnectionDialog connection={connection} owner={owner} integration={integration} onClose={() => setDialog(null)} />
      )}
    </li>
  )
}
