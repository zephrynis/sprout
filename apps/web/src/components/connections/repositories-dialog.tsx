import { useQuery } from '@tanstack/react-query'
import { useState } from 'react'
import { messageOf } from '@/components/settings/form-footer'
import { SettingsButton } from '@/components/settings/settings-button'
import { Dialog, DialogContent } from '@/components/ui/dialog/dialog'
import formStyles from '@/components/ui/form-dialog.module.css'
import { SearchField } from '@/components/ui/search-field/search-field'
import { SkeletonBlock } from '@/components/ui/skeleton-block'
import type { ConnectionSummary, Repository } from '@/lib/api/client'
import { repositoriesQuery } from '@/lib/api/queries'
import styles from './connections.module.css'

/** Lists worth searching. Fewer than this are quicker to read. */
const SEARCH_FROM = 8

export const matching = (repositories: Repository[], search: string) => {
  const wanted = search.trim().toLowerCase()
  return wanted ? repositories.filter(({ name }) => name.toLowerCase().includes(wanted)) : repositories
}

export function RepositorySearch({ count, value, onChange }: { count: number; value: string; onChange: (value: string) => void }) {
  if (count < SEARCH_FROM) return null
  return (
    <div className={styles.search}>
      <SearchField label="Search repositories" placeholder="Search repositories" value={value} onValueChange={onChange} />
    </div>
  )
}

/** The repositories a connection can reach right now. */
export function RepositoriesDialog({ connection, onClose }: { connection: ConnectionSummary; onClose: () => void }) {
  const list = useQuery(repositoriesQuery(connection.id))
  const [search, setSearch] = useState('')
  const shown = matching(list.data?.repositories ?? [], search)
  const count = list.data?.repositories.length ?? 0

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent
        className={formStyles.dialog}
        title={`Repositories in ${connection.name}`}
        description={
          list.data
            ? `${list.data.truncated ? `The first ${count}` : count} ${count === 1 ? 'repository' : 'repositories'} Sprout can read.`
            : 'What Sprout can read through this connection.'
        }
      >
        <div className={formStyles.form}>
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
              <RepositorySearch count={count} value={search} onChange={setSearch} />
              {list.data.note && <p className={styles.note}>{list.data.note}</p>}
              {(count > 0 || !list.data.note) && (
                <ul className={styles.repositories}>
                  {shown.map((repository) => (
                    <li key={repository.id} className={styles.repository}>
                      <span className={styles.repositoryName}>
                        {repository.url ? (
                          <a className={styles.link} href={repository.url} target="_blank" rel="noreferrer">
                            {repository.name}
                          </a>
                        ) : (
                          repository.name
                        )}
                      </span>
                      {repository.private && <span className="text-xs text-muted-foreground">Private</span>}
                    </li>
                  ))}
                  {shown.length === 0 && (
                    <li className={styles.empty}>{count === 0 ? 'It cannot reach any repositories.' : 'No repositories match.'}</li>
                  )}
                </ul>
              )}
            </>
          )}
        </div>
      </DialogContent>
    </Dialog>
  )
}
