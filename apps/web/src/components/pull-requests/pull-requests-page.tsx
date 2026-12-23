import {
  AlertCircleIcon,
  Cancel01Icon,
  GitPullRequestIcon,
  InboxCheckIcon,
  Menu01Icon,
  PlusSignIcon,
  Search01Icon,
} from '@hugeicons/core-free-icons'
import { useQuery } from '@tanstack/react-query'
import { Link, useNavigate } from '@tanstack/react-router'
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import filterStyles from '@/components/issues/issue-filters.module.css'
import pageStyles from '@/components/issues/issues-page.module.css'
import { Button } from '@/components/ui/button/button'
import { ButtonLink } from '@/components/ui/button-link'
import { EmptyState } from '@/components/ui/empty-state/empty-state'
import { FilterButton } from '@/components/ui/filter-button'
import { Icon } from '@/components/ui/lib/icons'
import { MultiMenu } from '@/components/ui/option-menu'
import { SearchField } from '@/components/ui/search-field/search-field'
import SegmentedControl from '@/components/ui/segmented-control/segmented-control'
import { type PullView, hostAccountQuery, pullApi, pullRequestsQuery, shownRepositoriesQuery } from '@/lib/api/pull-requests'
import { useSession } from '@/lib/session'
import type { PullRequestState } from '@/lib/types'
import { OpenPullDialog } from './open-pull-dialog'
import { PULL_STATES, PULL_STATE_LABEL, PullStateIcon } from './pull-meta'
import { PullList, PullListLoading } from './pull-list'
import styles from './pull-requests-page.module.css'

const VIEWS: { value: PullView; label: string }[] = [
  { value: 'review', label: 'To review' },
  { value: 'created', label: 'Created' },
  { value: 'all', label: 'All' },
]
const OPEN: PullRequestState[] = ['draft', 'open']
const isAddress = (text: string) => /^https?:\/\/\S+$/.test(text.trim())

/** Pull requests of every repository the workspace shows. */
export function PullRequestsPage({ view, onView, onOpenNavigation }: { view: PullView | undefined; onView: (view: PullView) => void; onOpenNavigation: () => void }) {
  const navigate = useNavigate()
  const isOwner = useSession()?.role === 'owner'
  const repositories = useQuery(shownRepositoriesQuery)
  const [states, setStates] = useState<PullRequestState[]>(OPEN)
  const [repositoryIds, setRepositoryIds] = useState<string[]>([])
  const [labels, setLabels] = useState<string[]>([])
  const [search, setSearch] = useState('')
  const [opening, setOpening] = useState(false)
  const searchRef = useRef<HTMLInputElement>(null)

  // Two of the views only mean something with an account. Most people have one, so theirs is asked for without waiting to hear.
  const account = useQuery(hostAccountQuery)
  const hasAccount = account.data?.hasAccount ?? false
  const shownView = account.data?.hasAccount === false ? 'all' : (view ?? 'review')
  const pulls = useQuery(pullRequestsQuery(shownView, states.length ? states : PULL_STATES))

  // "/" jumps to search, as on Issues.
  useEffect(() => {
    function onKey(event: KeyboardEvent) {
      const target = event.target as HTMLElement | null
      if (event.key !== '/' || event.metaKey || event.ctrlKey || event.altKey) return
      if (target?.closest('input, textarea, [contenteditable="true"], [role="menu"], [role="dialog"]')) return
      event.preventDefault()
      searchRef.current?.focus()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])

  // A pasted address opens its pull request, whatever the filters say.
  const address = isAddress(search) ? search.trim() : null
  const byAddress = useQuery({
    queryKey: ['pull-requests', 'find', address],
    queryFn: () => pullApi.find(address!),
    enabled: address !== null,
    retry: false,
  })
  const foundId = address ? byAddress.data?.id : undefined
  useEffect(() => {
    if (foundId) void navigate({ to: '/pull-requests/$pullRequestId', params: { pullRequestId: foundId } })
  }, [foundId, navigate])

  const all = useMemo(() => pulls.data?.pullRequests ?? [], [pulls.data])
  const needle = address ? '' : search.trim().toLowerCase()
  const visible = all.filter(
    (pull) =>
      (repositoryIds.length === 0 || repositoryIds.includes(pull.repository.id)) &&
      (labels.length === 0 || pull.labels.some((label) => labels.includes(label))) &&
      (!needle ||
        `${pull.title} #${pull.number} ${pull.repository.name} ${pull.author?.name ?? ''} ${pull.issues.join(' ')}`.toLowerCase().includes(needle)),
  )
  const knownLabels = useMemo(() => [...new Set(all.flatMap((pull) => pull.labels))].sort((a, b) => a.localeCompare(b)), [all])
  const isDefaultState = states.length === OPEN.length && OPEN.every((state) => states.includes(state))
  const activeFilters = repositoryIds.length + labels.length + (isDefaultState ? 0 : 1)
  const clearFilters = () => {
    setStates(OPEN)
    setRepositoryIds([])
    setLabels([])
  }

  const problem = repositories.error ?? account.error ?? pulls.error
  let body: ReactNode
  if (problem && !(pulls.data && account.data)) {
    body = (
      <EmptyState
        className={pageStyles.state}
        icon={<Icon icon={AlertCircleIcon} size={20} />}
        title="Pull requests could not be loaded"
        description="Check your connection, then try again."
        action={
          <Button size="sm" variant="secondary" onClick={() => void Promise.all([repositories.refetch(), account.refetch(), pulls.refetch()])}>
            Try again
          </Button>
        }
      />
    )
  } else if (repositories.isPending || account.isPending || pulls.isPending) {
    body = <PullListLoading />
  } else if (repositories.data?.length === 0) {
    body = (
      <EmptyState
        className={pageStyles.state}
        icon={<Icon icon={GitPullRequestIcon} size={20} />}
        title="No repositories are shown yet"
        description={
          isOwner
            ? 'Connect a code host in the workspace settings, then choose the repositories whose pull requests appear here.'
            : 'A workspace owner chooses the repositories whose pull requests appear here.'
        }
        action={isOwner ? <ButtonLink to="/settings/integrations">Open integrations</ButtonLink> : undefined}
      />
    )
  } else if (address && !foundId) {
    body = (
      <EmptyState
        className={pageStyles.state}
        icon={<Icon icon={Search01Icon} size={20} />}
        title={byAddress.isPending ? 'Looking it up' : 'Not found'}
        description={byAddress.isPending ? 'One moment.' : 'No pull request here has this address. Its repository may not be shown in this workspace.'}
        action={
          <Button size="sm" variant="secondary" onClick={() => setSearch('')}>
            Clear search
          </Button>
        }
      />
    )
  } else if (visible.length === 0) {
    const isNarrowed = needle !== '' || activeFilters > 0
    const isReading = !isNarrowed && (repositories.data ?? []).some((repository) => !repository.syncedAt && !repository.error)
    body = (
      <EmptyState
        className={pageStyles.state}
        icon={<Icon icon={isNarrowed ? Search01Icon : shownView === 'review' ? InboxCheckIcon : GitPullRequestIcon} size={20} />}
        title={isNarrowed ? 'No pull requests match' : isReading ? 'Reading pull requests' : shownView === 'review' ? 'Nothing to review' : 'No open pull requests'}
        description={
          isNarrowed
            ? 'Try fewer filters.'
            : isReading
              ? 'They appear here within a minute or so.'
              : shownView === 'review'
                ? 'Nobody is waiting for a review from you.'
                : shownView === 'created'
                  ? 'You have none open at the moment.'
                  : 'None of the repositories shown here has one open.'
        }
        action={
          isNarrowed ? (
            <Button
              size="sm"
              variant="secondary"
              onClick={() => {
                setSearch('')
                clearFilters()
              }}
            >
              Clear search and filters
            </Button>
          ) : undefined
        }
      />
    )
  } else {
    body = (
      <>
        <PullList pulls={visible} />
        {pulls.data?.truncated && <p className={styles.more}>Only the {all.length} most recently changed are listed. Narrow the filters to see others.</p>}
      </>
    )
  }

  return (
    <div className={pageStyles.page}>
      <header className={pageStyles.header}>
        <div className={pageStyles.titleRow}>
          <Button variant="ghost" size="sm" iconOnly className={pageStyles.menuButton} aria-label="Open navigation" onClick={onOpenNavigation}>
            <Icon icon={Menu01Icon} size={18} />
          </Button>
          <h1 className={pageStyles.title}>Pull requests</h1>
          {pulls.isSuccess && (
            <span className={pageStyles.titleCount} aria-live="polite">
              {visible.length === all.length ? all.length : `${visible.length} of ${all.length}`}
            </span>
          )}
        </div>
        {hasAccount && (repositories.data?.length ?? 0) > 0 && (
          <div className={pageStyles.actions}>
            <Button size="sm" data-primary="" className={pageStyles.newWide} onClick={() => setOpening(true)}>
              <Icon icon={PlusSignIcon} size={16} />
              Open pull request
            </Button>
            <Button size="sm" iconOnly data-primary="" className={pageStyles.newCompact} aria-label="Open pull request" onClick={() => setOpening(true)}>
              <Icon icon={PlusSignIcon} size={16} />
            </Button>
          </div>
        )}
      </header>

      <div className={filterStyles.toolbar}>
        {hasAccount && (
          <SegmentedControl label="Show" fullWidth className={styles.views} options={VIEWS} value={shownView} onValueChange={(value) => onView(value as PullView)} />
        )}
        <div className={filterStyles.search}>
          <SearchField ref={searchRef} label="Search pull requests" placeholder="Search or paste an address" value={search} onValueChange={setSearch} />
        </div>
        <div className={filterStyles.filters} role="group" aria-label="Filters">
          <MultiMenu
            label="State"
            options={PULL_STATES.map((state) => ({ value: state, label: PULL_STATE_LABEL[state], icon: <PullStateIcon state={state} /> }))}
            value={states}
            onChange={(next) => setStates(PULL_STATES.filter((state) => next.includes(state)))}
            trigger={<FilterButton label="State" active={isDefaultState ? 0 : states.length} />}
          />
          <MultiMenu
            label="Repository"
            options={(repositories.data ?? []).map(({ id, name }) => ({ value: id, label: name }))}
            value={repositoryIds}
            onChange={setRepositoryIds}
            empty="No repositories"
            trigger={<FilterButton label="Repository" active={repositoryIds.length} />}
          />
          <MultiMenu
            label="Labels"
            options={knownLabels.map((label) => ({ value: label, label }))}
            value={labels}
            onChange={setLabels}
            empty="No labels on these"
            trigger={<FilterButton label="Labels" active={labels.length} />}
          />
          {activeFilters > 0 && (
            <button type="button" className={filterStyles.clearFilters} aria-label="Clear filters" onClick={clearFilters}>
              <span className={filterStyles.clearText}>Clear</span>
              <Icon icon={Cancel01Icon} size={16} className={filterStyles.clearIcon} />
            </button>
          )}
        </div>
      </div>

      <div className={pageStyles.content}>
        {account.data?.hasAccount === false && (repositories.data?.length ?? 0) > 0 && (
          <p className={styles.connect}>
            <Link to="/account/connected-accounts">Connect your own account</Link> to see what is waiting for your review, and to comment, review and merge from here.
          </p>
        )}
        {body}
      </div>
      <OpenPullDialog open={opening} onOpenChange={setOpening} />
    </div>
  )
}
