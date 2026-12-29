import { Book02Icon, PlusSignIcon, Search01Icon } from '@hugeicons/core-free-icons'
import { Link } from '@tanstack/react-router'
import { useRef, useState } from 'react'
import { ResultCount } from '@/components/issues/issue-filters'
import filterStyles from '@/components/issues/issue-filters.module.css'
import { CreateButton } from '@/components/page/create-button'
import { ListContent, ListPage, listState, listToolbar } from '@/components/page/list-page'
import { Button } from '@/components/ui/button/button'
import { EmptyState } from '@/components/ui/empty-state/empty-state'
import { ErrorState } from '@/components/ui/error-state'
import { Icon } from '@/components/ui/lib/icons'
import { SearchField } from '@/components/ui/search-field/search-field'
import { Skeleton } from '@/components/ui/skeleton/skeleton'
import { useSearchShortcut } from '@/hooks/use-search-shortcut'
import type { Team } from '@/lib/api/client'
import { ago } from '@/lib/dates'
import { type SyncedDoc, useDocs, useSyncStatus } from '@/lib/sync'
import { CreateDocDialog } from './create-doc-dialog'
import styles from './docs-page.module.css'

function DocRow({ doc }: { doc: SyncedDoc }) {
  return (
    <li>
      <Link to="/docs/$docId" params={{ docId: doc.id }} className={styles.row}>
        <Icon icon={Book02Icon} size={16} className={styles.icon} />
        <span className={styles.title}>{doc.title}</span>
        <span className={styles.edited}>
          Edited {ago(doc.updatedAt)}
          {doc.updatedBy && <span className={styles.editor}> by {doc.updatedBy.name}</span>}
        </span>
      </Link>
    </li>
  )
}

function LoadingList() {
  return (
    <div className={styles.list} aria-busy="true" aria-label="Loading documents">
      {Array.from({ length: 4 }, (_, index) => (
        <div key={index} className={styles.placeholder}>
          <Skeleton lines={1} label="Loading document" />
        </div>
      ))}
    </div>
  )
}

/** The documents of a team, the one that changed last first. */
export function DocsPage({ team }: { team: Team }) {
  const docs = useDocs(team.id)
  const { state, retry } = useSyncStatus()
  const [isCreating, setIsCreating] = useState(false)
  const [query, setQuery] = useState('')
  const searchRef = useRef<HTMLInputElement>(null)
  useSearchShortcut(searchRef)

  const needle = query.trim().toLowerCase()
  const visible = (docs ?? []).filter(({ title }) => title.toLowerCase().includes(needle))

  let body
  if (!docs) {
    body = state === 'failed' ? <ErrorState className={listState} title="Documents could not be loaded" onRetry={retry} /> : <LoadingList />
  } else if (docs.length === 0) {
    body = (
      <EmptyState
        className={listState}
        icon={<Icon icon={Book02Icon} size={20} />}
        title={`${team.name} has no documents yet`}
        description="Write down what the team should not have to ask twice, such as plans, decisions and how things are done."
        action={
          <Button size="sm" data-primary="" onClick={() => setIsCreating(true)}>
            <Icon icon={PlusSignIcon} size={16} />
            New document
          </Button>
        }
      />
    )
  } else if (visible.length === 0) {
    body = (
      <EmptyState
        className={listState}
        icon={<Icon icon={Search01Icon} size={20} />}
        title="No matching documents"
        description={`No document has “${query.trim()}” in its title.`}
        action={
          <Button size="sm" variant="secondary" onClick={() => setQuery('')}>
            Show all documents
          </Button>
        }
      />
    )
  } else {
    body = (
      <ul className={styles.list}>
        {visible.map((doc) => (
          <DocRow key={doc.id} doc={doc} />
        ))}
      </ul>
    )
  }

  return (
    <ListPage
      title="Docs"
      team={team}
      actions={<CreateButton label="New document" onClick={() => setIsCreating(true)} />}
      toolbar={
        <div className={listToolbar}>
          <div className={filterStyles.search}>
            <SearchField ref={searchRef} label="Search documents by title" placeholder="Search documents" value={query} onValueChange={setQuery} />
          </div>
          <ResultCount shown={visible.length} total={docs?.length ?? 0} />
        </div>
      }
    >
      <ListContent>{body}</ListContent>
      <CreateDocDialog team={team} open={isCreating} onOpenChange={setIsCreating} />
    </ListPage>
  )
}
