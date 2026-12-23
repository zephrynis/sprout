import { useQuery } from '@tanstack/react-query'
import { useState, type FormEvent } from 'react'
import { messageOf } from '@/components/settings/form-footer'
import { SettingsButton } from '@/components/settings/settings-button'
import { Button } from '@/components/ui/button/button'
import { ButtonAnchor } from '@/components/ui/button-link'
import { Checkbox } from '@/components/ui/checkbox/checkbox'
import { Dialog, DialogContent } from '@/components/ui/dialog/dialog'
import formStyles from '@/components/ui/form-dialog.module.css'
import { Select } from '@/components/ui/select/select'
import { SkeletonBlock } from '@/components/ui/skeleton-block'
import { NotFoundError } from '@/lib/api/client'
import { appSetupQuery, installationRepositoriesQuery, useFinishAppSetup } from '@/lib/api/queries'
import styles from './connections.module.css'
import { RepositorySearch, matching } from './repositories-dialog'

/** GitHub's limit for one connection. */
const MAX_REPOSITORIES = 500

/** The second half of connecting a workspace: back from signing in, choosing what to connect. */
export function ChooseRepositoriesDialog({ setupId, onClose }: { setupId: string; onClose: () => void }) {
  // Loaded again on returning to this window, which is how a new installation shows up.
  const setup = useQuery(appSetupQuery(setupId))
  const usable = setup.data?.installations.filter((installation) => !installation.suspended) ?? []
  const [picked, setPicked] = useState<string | null>(null)
  const installationId = picked ?? usable[0]?.id
  const ended = setup.error instanceof NotFoundError

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent
        className={formStyles.dialog}
        title="Choose repositories"
        description="Sprout reads only the ones you choose, whoever uses the workspace. Only repositories you can open yourself are listed."
      >
        <div className={formStyles.form}>
          {setup.isPending ? (
            <SkeletonBlock label="Loading accounts" className="h-40" />
          ) : setup.isError ? (
            <>
              <p role="alert" className="text-sm text-destructive">
                {ended ? 'This setup has ended. Close it and connect again.' : messageOf(setup.error, 'The accounts could not be loaded.')}
              </p>
              <div className={formStyles.footer}>
                <Button size="sm" variant="ghost" onClick={onClose}>
                  Close
                </Button>
                {!ended && (
                  <Button size="sm" data-primary="" onClick={() => setup.refetch()}>
                    Try again
                  </Button>
                )}
              </div>
            </>
          ) : (
            <>
              {installationId && (
                <Select
                  label="Account"
                  value={installationId}
                  onValueChange={setPicked}
                  options={usable.map(({ id, accountName }) => ({ value: id, label: accountName }))}
                />
              )}
              {installationId ? (
                <RepositoryChoice
                  // Keyed so ticks never carry over from one account to another.
                  key={installationId}
                  setupId={setupId}
                  installationId={installationId}
                  installUrl={setup.data.installUrl}
                  onRefresh={() => void setup.refetch()}
                  onClose={onClose}
                />
              ) : (
                <>
                  <div className={styles.note}>
                    <p>The app is not installed on any account you can reach yet. Install it, then come back to this page.</p>
                    <div className="mt-3 flex flex-wrap gap-2">
                      <ButtonAnchor href={setup.data.installUrl} target="_blank" rel="noreferrer">
                        Install on {setup.data.integration.name}
                      </ButtonAnchor>
                      <SettingsButton disabled={setup.isFetching} onClick={() => setup.refetch()}>
                        {setup.isFetching ? 'Checking…' : 'Check again'}
                      </SettingsButton>
                    </div>
                  </div>
                  <div className={formStyles.footer}>
                    <Button size="sm" variant="ghost" onClick={onClose}>
                      Cancel
                    </Button>
                  </div>
                </>
              )}
            </>
          )}
        </div>
      </DialogContent>
    </Dialog>
  )
}

function RepositoryChoice({
  setupId,
  installationId,
  installUrl,
  onRefresh,
  onClose,
}: {
  setupId: string
  installationId: string
  installUrl: string
  /** Looks for newly added accounts; the repositories are reloaded here. */
  onRefresh: () => void
  onClose: () => void
}) {
  const list = useQuery(installationRepositoriesQuery(setupId, installationId))
  const finish = useFinishAppSetup(setupId)
  const [search, setSearch] = useState('')
  /** Null until something is ticked: then what is already connected applies. */
  const [edited, setEdited] = useState<ReadonlySet<string> | null>(null)
  const chosen = edited ?? new Set(list.data?.selected)
  const repositories = list.data?.repositories ?? []
  const shown = matching(repositories, search)
  const allShown = shown.length > 0 && shown.every(({ id }) => chosen.has(id))

  function set(ids: string[], on: boolean) {
    const next = new Set(chosen)
    for (const id of ids) {
      if (on) next.add(id)
      else next.delete(id)
    }
    setEdited(next)
  }

  function submit(event: FormEvent) {
    event.preventDefault()
    if (chosen.size === 0 || chosen.size > MAX_REPOSITORIES) return
    finish.mutate({ installationId, repositoryIds: [...chosen] }, { onSuccess: onClose })
  }

  return (
    <form onSubmit={submit} className={formStyles.form}>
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
          <div className="flex items-center justify-between gap-3">
            <p className="text-sm text-muted-foreground" role="status">
              {chosen.size} of {repositories.length} chosen
              {list.data.truncated && ` (only the first ${repositories.length} are listed)`}
            </p>
            <SettingsButton variant="ghost" compact disabled={shown.length === 0} onClick={() => set(shown.map(({ id }) => id), !allShown)}>
              {allShown ? 'Clear' : 'Choose'} {search.trim() ? 'matches' : 'all'}
            </SettingsButton>
          </div>
          <div className={styles.repositories}>
            {shown.map((repository) => {
              const id = `repository-${repository.id}`
              return (
                <label key={repository.id} htmlFor={id} className={styles.repository}>
                  <Checkbox
                    id={id}
                    aria-label={repository.name}
                    checked={chosen.has(repository.id)}
                    onCheckedChange={(on) => set([repository.id], on === true)}
                  />
                  <span className={styles.repositoryName}>{repository.name}</span>
                  {repository.private && <span className="text-xs text-muted-foreground">Private</span>}
                </label>
              )
            })}
            {shown.length === 0 && (
              <p className={styles.empty}>
                {repositories.length === 0 ? 'The app cannot read any repository you can open in this account.' : 'No repositories match.'}
              </p>
            )}
          </div>
          <p className="text-sm text-muted-foreground">
            Something missing?{' '}
            <a className={styles.link} href={installUrl} target="_blank" rel="noreferrer">
              Change what the app can access
            </a>
            , then{' '}
            <button
              type="button"
              className={styles.textButton}
              disabled={list.isFetching}
              onClick={() => {
                onRefresh()
                void list.refetch()
              }}
            >
              {list.isFetching ? 'checking…' : 'check again'}
            </button>
            .
          </p>
        </>
      )}
      {chosen.size > MAX_REPOSITORIES && (
        <p role="alert" className="text-sm text-destructive">
          Choose at most {MAX_REPOSITORIES} repositories.
        </p>
      )}
      {finish.isError && (
        <p role="alert" className="text-sm text-destructive">
          {messageOf(finish.error, 'The repositories could not be connected. Try again.')}
        </p>
      )}
      <div className={formStyles.footer}>
        <Button size="sm" type="button" variant="ghost" onClick={onClose}>
          Cancel
        </Button>
        <Button size="sm" data-primary="" type="submit" disabled={finish.isPending || chosen.size === 0 || chosen.size > MAX_REPOSITORIES}>
          {finish.isPending ? 'Connecting…' : 'Connect repositories'}
        </Button>
      </div>
    </form>
  )
}
