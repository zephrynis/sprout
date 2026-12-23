import { useQuery } from '@tanstack/react-query'
import { useState, type FormEvent } from 'react'
import { CopyField } from '@/components/settings/copy-field'
import { messageOf } from '@/components/settings/form-footer'
import { SettingsButton } from '@/components/settings/settings-button'
import { Section, row } from '@/components/settings/settings-layout'
import { Button } from '@/components/ui/button/button'
import { Checkbox } from '@/components/ui/checkbox/checkbox'
import { Dialog, DialogContent } from '@/components/ui/dialog/dialog'
import { ErrorState } from '@/components/ui/error-state'
import formStyles from '@/components/ui/form-dialog.module.css'
import { Input } from '@/components/ui/input/input'
import { SkeletonBlock } from '@/components/ui/skeleton-block'
import type { ConnectionSummary } from '@/lib/api/client'
import {
  type ShownRepository,
  shownRepositoriesQuery,
  useChooseRepositories,
  useSaveWebhook,
  useSyncRepository,
  webhookQuery,
} from '@/lib/api/pull-requests'
import { repositoriesQuery } from '@/lib/api/queries'
import { ago } from '@/lib/dates'
import styles from './connections.module.css'
import { ProviderMark } from './provider-mark'
import { RepositorySearch, matching } from './repositories-dialog'

/** Chooses the repositories whose pull requests the whole workspace sees. */
export function ShowPullRequestsDialog({ connection, onClose }: { connection: ConnectionSummary; onClose: () => void }) {
  const list = useQuery({ ...repositoriesQuery(connection.id), refetchOnWindowFocus: false })
  const choose = useChooseRepositories()
  const [search, setSearch] = useState('')
  /** Null until something is ticked: then what is shown already applies. */
  const [edited, setEdited] = useState<ReadonlySet<string> | null>(null)
  const before = new Set(list.data?.shown)
  const chosen = edited ?? before
  const repositories = list.data?.repositories ?? []
  const shown = matching(repositories, search)
  const removed = [...before].filter((id) => !chosen.has(id)).length

  function set(id: string, on: boolean) {
    const next = new Set(chosen)
    if (on) next.add(id)
    else next.delete(id)
    setEdited(next)
  }
  function submit(event: FormEvent) {
    event.preventDefault()
    choose.mutate({ connectionId: connection.id, repositoryIds: [...chosen] }, { onSuccess: onClose })
  }

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent className={formStyles.dialog} title="Show pull requests" description="Choose the repositories whose pull requests appear in this workspace.">
        <form className={formStyles.form} onSubmit={submit}>
          <p className={styles.note} data-tone="warning">
            Everyone in this workspace can then read the pull requests, comments and code of these repositories, including private ones.
            Commenting, reviewing and merging still take each person's own account.
          </p>
          {list.isPending ? (
            <SkeletonBlock label="Loading repositories" className="h-40" />
          ) : list.isError ? (
            <div className="flex flex-col items-start gap-3">
              <p role="alert" className="text-sm text-destructive">
                {messageOf(list.error, 'The repositories could not be loaded.')}
              </p>
              <SettingsButton onClick={() => list.refetch()}>Try again</SettingsButton>
            </div>
          ) : (
            <>
              <RepositorySearch count={repositories.length} value={search} onChange={setSearch} />
              {list.data.note && <p className={styles.note}>{list.data.note}</p>}
              <div className={styles.repositories}>
                {shown.map((repository) => {
                  const id = `show-${repository.id}`
                  return (
                    <label key={repository.id} htmlFor={id} className={styles.repository}>
                      <Checkbox
                        id={id}
                        aria-label={repository.name}
                        checked={chosen.has(repository.id)}
                        onCheckedChange={(on) => set(repository.id, on === true)}
                      />
                      <span className={styles.repositoryName}>{repository.name}</span>
                      {repository.private && <span className="text-xs text-muted-foreground">Private</span>}
                    </label>
                  )
                })}
                {shown.length === 0 && (
                  <p className={styles.empty}>{repositories.length === 0 ? 'It cannot reach any repositories.' : 'No repositories match.'}</p>
                )}
              </div>
            </>
          )}
          {removed > 0 && (
            <p className="text-sm text-muted-foreground">
              {removed === 1 ? 'One repository is' : `${removed} repositories are`} no longer shown. Links to issues and reviewed marks there are forgotten.
            </p>
          )}
          {choose.isError && (
            <p role="alert" className="text-sm text-destructive">
              {messageOf(choose.error, 'That could not be saved. Try again.')}
            </p>
          )}
          <div className={formStyles.footer}>
            <Button size="sm" type="button" variant="ghost" onClick={onClose}>
              Cancel
            </Button>
            <Button size="sm" data-primary="" type="submit" disabled={edited === null || choose.isPending}>
              {choose.isPending ? 'Saving…' : 'Save'}
            </Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  )
}

/** The repositories shown now, whether they are up to date, and how changes reach Sprout. */
export function ShownRepositories({ canManage }: { canManage: boolean }) {
  const repositories = useQuery({ ...shownRepositoriesQuery, refetchInterval: 15_000 })
  if (repositories.isSuccess && repositories.data.length === 0) return null
  return (
    <Section
      title="Pull requests"
      description={canManage ? 'The repositories whose pull requests everyone here can read.' : 'The repositories whose pull requests you can read here.'}
    >
      {repositories.isPending ? (
        <SkeletonBlock label="Loading repositories" className="h-14" />
      ) : repositories.isError ? (
        <ErrorState title="Repositories could not be loaded" onRetry={() => repositories.refetch()} />
      ) : (
        <ul className="rounded-lg border">
          {repositories.data.map((repository) => (
            <RepositoryRow key={repository.id} repository={repository} canManage={canManage} />
          ))}
        </ul>
      )}
    </Section>
  )
}

function RepositoryRow({ repository, canManage }: { repository: ShownRepository; canManage: boolean }) {
  const sync = useSyncRepository()
  const [isSettingUp, setIsSettingUp] = useState(false)
  const facts = [
    repository.private ? 'Private' : 'Public',
    repository.syncedAt ? `read ${ago(repository.syncedAt)}` : 'being read for the first time',
    repository.lastEventAt ? `last told of a change ${ago(repository.lastEventAt)}` : 'checked every few minutes',
  ]
  // GitHub's app reports changes by itself.
  const canSetUp = repository.integration.provider !== 'github'
  return (
    <li className={row}>
      <ProviderMark provider={repository.integration.provider} />
      <div className={styles.info}>
        <p className="truncate font-medium">{repository.name}</p>
        <p className="text-xs text-muted-foreground">{facts.join(' · ')}</p>
        {repository.error && <p className={`text-xs ${styles.problem}`}>{repository.error}</p>}
        {sync.isError && (
          <p role="alert" className="text-xs text-destructive">
            {messageOf(sync.error, 'That did not work. Try again.')}
          </p>
        )}
      </div>
      {canManage && (
        <div className={styles.actions}>
          {canSetUp && (
            <SettingsButton compact onClick={() => setIsSettingUp(true)}>
              Report changes
            </SettingsButton>
          )}
          <SettingsButton compact disabled={sync.isPending || sync.isSuccess} onClick={() => sync.mutate(repository.id, { onSuccess: () => setTimeout(sync.reset, 5000) })}>
            {sync.isSuccess ? 'Reading…' : 'Sync now'}
          </SettingsButton>
        </div>
      )}
      {isSettingUp && <WebhookDialog repository={repository} onClose={() => setIsSettingUp(false)} />}
    </li>
  )
}

/** Setting up events by hand, where each repository has its own. */
function WebhookDialog({ repository, onClose }: { repository: ShownRepository; onClose: () => void }) {
  const setup = useQuery(webhookQuery(repository.id))
  const save = useSaveWebhook(repository.id)
  const [secret, setSecret] = useState('')
  const host = repository.integration.name
  const theirs = setup.data?.kind === 'theirs'
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent
        className={formStyles.dialog}
        title="Report changes at once"
        description={`Without this, Sprout looks at ${repository.name} every few minutes. With it, ${host} says when something changes.`}
      >
        <form
          className={formStyles.form}
          onSubmit={(event) => {
            event.preventDefault()
            save.mutate(theirs ? secret.trim() : undefined, { onSuccess: () => setSecret('') })
          }}
        >
          {setup.isPending ? (
            <SkeletonBlock label="Loading" className="h-40" />
          ) : setup.isError ? (
            <ErrorState title="This could not be loaded" onRetry={() => setup.refetch()} />
          ) : !setup.data.url ? (
            <p className={styles.note} data-tone="warning">
              Sprout does not know its own address yet. An administrator has to set PUBLIC_URL for the API first.
            </p>
          ) : (
            <>
              <div className={styles.note}>
                <p>
                  {setup.data.settingsUrl ? (
                    <a className={styles.link} href={setup.data.settingsUrl} target="_blank" rel="noreferrer">
                      Add a webhook at {host}
                    </a>
                  ) : (
                    `Add a webhook at ${host}`
                  )}{' '}
                  with the address below, for these events: {setup.data.events.join(', ')}.{' '}
                  {theirs ? 'Generate a signing token there and paste it here.' : 'Make a secret here and paste it there.'}
                </p>
              </div>
              <div className="flex flex-col gap-1.5">
                <p className="text-sm font-medium">Address</p>
                <CopyField label="Address" value={setup.data.url} />
              </div>
              {save.data?.newSecret && (
                <div className="flex flex-col gap-1.5">
                  <p className="text-sm font-medium">Secret</p>
                  <CopyField label="Secret" value={save.data.newSecret} />
                  <p className="text-sm text-muted-foreground">Copy it now: it is not shown again.</p>
                </div>
              )}
              {theirs && (
                <Input
                  label="Signing token"
                  type="password"
                  value={secret}
                  onChange={(event) => setSecret(event.target.value)}
                  autoComplete="off"
                  spellCheck={false}
                  description={setup.data.hasSecret ? 'One is stored. Paste another to replace it.' : 'It starts with whsec_. Needs GitLab 19 or newer.'}
                />
              )}
              <p className="text-sm text-muted-foreground" role="status">
                {setup.data.lastEventAt
                  ? `Last heard from ${host} ${ago(setup.data.lastEventAt)}.`
                  : setup.data.hasSecret
                    ? `Nothing has arrived from ${host} yet.`
                    : 'Not set up yet.'}
              </p>
            </>
          )}
          {save.isError && (
            <p role="alert" className="text-sm text-destructive">
              {messageOf(save.error, 'That could not be saved. Try again.')}
            </p>
          )}
          <div className={formStyles.footer}>
            <Button size="sm" type="button" variant="ghost" onClick={onClose}>
              Close
            </Button>
            {setup.data?.url && (
              <Button size="sm" data-primary="" type="submit" disabled={save.isPending || (theirs && !secret.trim())}>
                {theirs ? 'Save token' : setup.data.hasSecret ? 'Make a new secret' : 'Make a secret'}
              </Button>
            )}
          </div>
        </form>
      </DialogContent>
    </Dialog>
  )
}
