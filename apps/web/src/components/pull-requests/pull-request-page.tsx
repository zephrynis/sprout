import {
  AlertCircleIcon,
  ArrowLeft01Icon,
  ArrowUpRight01Icon,
  Cancel01Icon,
  GitPullRequestClosedIcon,
  GitPullRequestDraftIcon,
  InformationCircleIcon,
  Menu01Icon,
  MoreHorizontalIcon,
  RefreshIcon,
  Search01Icon,
} from '@hugeicons/core-free-icons'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { Link, useNavigate } from '@tanstack/react-router'
import { Suspense, lazy, useEffect, useState } from 'react'
import { ActionItem, ActionMenu, ActionSeparator } from '@/components/inbox/action-menu'
import { messageOf } from '@/components/settings/form-footer'
import { Button } from '@/components/ui/button/button'
import { Dialog, DialogContent } from '@/components/ui/dialog/dialog'
import { EmptyState } from '@/components/ui/empty-state/empty-state'
import { Icon } from '@/components/ui/lib/icons'
import SegmentedControl from '@/components/ui/segmented-control/segmented-control'
import { ApiError, NotFoundError } from '@/lib/api/client'
import { type PullRequest, filesQuery, pullRequestQuery, useRefreshPullRequest } from '@/lib/api/pull-requests'
import { ago } from '@/lib/dates'
import { AccountChanged, ActingAs } from './acting-as'
import { loadDiffTab } from './load-diff-tab'
import { MergeDialog, type MergeKind } from './merge-dialog'
import { Overview } from './overview'
import styles from './pull-request-page.module.css'
import { ReviewDialog } from './review-dialog'
import { useReviewDraft } from './review-draft'
import { usePull } from './use-pull'

const DiffTab = lazy(() => loadDiffTab().then((module) => ({ default: module.DiffTab })))

/** Changes to more files than this are only fetched when someone opens them: each fifty cost the host a request. */
const PRELOAD_FILES = 300
/** For people who asked their browser to be careful with data. */
const savesData = () => (navigator as { connection?: { saveData?: boolean } }).connection?.saveData === true

export type PullTab = 'overview' | 'diff'

function Loaded({ pull, tab, file, onOpenNavigation }: { pull: PullRequest; tab: PullTab; file?: string; onOpenNavigation: () => void }) {
  const navigate = useNavigate()
  const queryClient = useQueryClient()
  const actions = usePull(pull)
  const review = useReviewDraft(pull.id)
  const refresh = useRefreshPullRequest(pull.id)
  const [merging, setMerging] = useState<MergeKind | null>(null)
  const [isReviewing, setIsReviewing] = useState(false)
  const [isClosing, setIsClosing] = useState(false)
  const host = pull.integration.name
  const merge = actions.can('merge')
  const waiting = review.draft.comments.length

  // The changes are often next. Fetched once this page is complete, so that they do not slow it down.
  const isComplete = actions.acting !== null && actions.copy === null && actions.denied === null
  const isSmall = pull.changedFiles !== null && pull.changedFiles <= PRELOAD_FILES
  useEffect(() => {
    if (tab !== 'overview' || !isComplete || !isSmall || savesData()) return
    const soon = window.setTimeout(() => {
      // If either fails, opening the tab tries again and says so.
      loadDiffTab().catch(() => {})
      void queryClient.prefetchQuery(filesQuery(pull.id))
    }, 300)
    return () => window.clearTimeout(soon)
  }, [tab, isComplete, isSmall, queryClient, pull.id, actions.seenSha])

  const setTab = (next: string) =>
    void navigate({
      to: '/pull-requests/$pullRequestId',
      params: { pullRequestId: pull.id },
      search: next === 'diff' ? { tab: 'diff' } : {},
      replace: true,
    })

  const mainActions = (
    <>
      {actions.can('review') && (
        <Button size="sm" variant="secondary" className={styles.button} disabled={actions.isBusy} onClick={() => setIsReviewing(true)}>
          {waiting > 0 ? `Review (${waiting})` : 'Review'}
        </Button>
      )}
      {merge && !pull.isMerging && (
        <Button
          size="sm"
          data-primary=""
          className={styles.button}
          title={merge.reason ?? undefined}
          disabled={actions.isBusy || merge.reason !== null || actions.hasNewCommits}
          onClick={() => setMerging('merge')}
        >
          Merge
        </Button>
      )}
    </>
  )

  return (
    <>
      <header className={styles.header}>
        <Button variant="ghost" size="sm" iconOnly className={styles.menuButton} aria-label="Open navigation" onClick={onOpenNavigation}>
          <Icon icon={Menu01Icon} size={18} />
        </Button>
        <nav aria-label="Breadcrumb" className={styles.crumbs}>
          <Link to="/pull-requests" className={styles.back} aria-label="Back to pull requests">
            <Icon icon={ArrowLeft01Icon} size={16} />
            <span>Pull requests</span>
          </Link>
          <span className={styles.crumbSep} aria-hidden="true">
            /
          </span>
          <span className={styles.crumbRepository} title={pull.repository.name}>
            {pull.repository.name}
          </span>
          <span className={styles.crumbNumber} aria-current="page">
            #{pull.number}
          </span>
        </nav>
        <SegmentedControl
          label="View"
          fullWidth
          className={styles.tabs}
          value={tab}
          onValueChange={setTab}
          options={[
            { value: 'overview', label: 'Overview' },
            {
              value: 'diff',
              label: 'Diff',
              accessory: pull.changedFiles === null ? undefined : <span className={styles.tabCount}>{pull.changedFiles}</span>,
            },
          ]}
        />
        <div className={styles.headerActions}>
          <ActingAs pull={pull} actions={actions} />
          <span className={styles.wide}>{mainActions}</span>
          <ActionMenu
            label="More"
            trigger={
              <button type="button" className={styles.iconButton} aria-label="More">
                <Icon icon={MoreHorizontalIcon} size={18} />
              </button>
            }
          >
            {pull.url && (
              <ActionItem icon={<Icon icon={ArrowUpRight01Icon} size={16} />} onSelect={() => window.open(pull.url!, '_blank', 'noopener,noreferrer')}>
                Open on {host}
              </ActionItem>
            )}
            <ActionItem
              icon={<Icon icon={RefreshIcon} size={16} />}
              disabled={refresh.isPending}
              onSelect={() =>
                refresh.mutate(undefined, { onError: (error) => actions.setNotice({ tone: 'error', text: messageOf(error, error.message) }) })
              }
            >
              Refresh
            </ActionItem>
            {actions.can('draft') && (
              <ActionItem icon={<Icon icon={GitPullRequestDraftIcon} size={16} />} disabled={actions.isBusy} onSelect={() => void actions.run({ kind: 'draft' })}>
                Turn into a draft
              </ActionItem>
            )}
            {actions.can('close') && (
              <>
                <ActionSeparator />
                <ActionItem icon={<Icon icon={GitPullRequestClosedIcon} size={16} />} disabled={actions.isBusy} danger onSelect={() => setIsClosing(true)}>
                  Close without merging
                </ActionItem>
              </>
            )}
          </ActionMenu>
        </div>
      </header>

      {actions.denied && (
        <p role="alert" className={styles.notice} data-tone="error">
          <Icon icon={AlertCircleIcon} size={16} />
          <span>{host} did not let Sprout read this pull request. Nothing can be sent from here until it does.</span>
          <button type="button" className={styles.noticeAction} disabled={actions.denied.isFetching} onClick={actions.denied.retry}>
            {actions.denied.isFetching ? 'Trying…' : 'Try again'}
          </button>
        </p>
      )}
      {actions.copy?.error && (
        <p role="alert" className={styles.notice} data-tone="error">
          <Icon icon={AlertCircleIcon} size={16} />
          <span>
            The conversation was read {ago(actions.copy.asOf)} and could not be updated. {actions.copy.error instanceof ApiError ? actions.copy.error.message : 'Sprout could not be reached.'}
            {actions.copy.isHolding && ' Nothing can be sent from here until it is.'}
          </span>
          <button type="button" className={styles.noticeAction} disabled={actions.copy.isFetching} onClick={actions.copy.retry}>
            {actions.copy.isFetching ? 'Trying…' : 'Try again'}
          </button>
        </p>
      )}
      {actions.hasNewCommits && (
        <p role="status" className={styles.notice}>
          <Icon icon={InformationCircleIcon} size={16} />
          <span>New commits have arrived. What you see is the version from before them.</span>
          <button type="button" className={styles.noticeAction} onClick={actions.showNewest}>
            Show the newest
          </button>
        </p>
      )}
      {actions.accountChangedTo && (
        <p role="alert" className={styles.notice} data-tone="error">
          <Icon icon={AlertCircleIcon} size={16} />
          <span>
            You now act as {actions.accountChangedTo.name}, not {actions.account?.name}. Nothing can be sent from here until you agree to that.
          </span>
          <button type="button" className={styles.noticeAction} onClick={() => actions.acceptAccount(actions.accountChangedTo!)}>
            Go on as {actions.accountChangedTo.name}
          </button>
        </p>
      )}
      {actions.notice && (
        <p role={actions.notice.tone === 'error' ? 'alert' : 'status'} className={styles.notice} data-tone={actions.notice.tone}>
          <Icon icon={actions.notice.tone === 'error' ? AlertCircleIcon : InformationCircleIcon} size={16} />
          <span>{actions.notice.text}</span>
          <button type="button" className={styles.noticeClose} aria-label="Dismiss" onClick={() => actions.setNotice(null)}>
            <Icon icon={Cancel01Icon} size={16} />
          </button>
        </p>
      )}

      {tab === 'overview' ? (
        <Overview pull={pull} actions={actions} onMerge={setMerging} />
      ) : (
        <Suspense fallback={<p className={styles.loadingTab}>Loading…</p>}>
          <DiffTab pull={pull} actions={actions} review={review} openFile={file} />
        </Suspense>
      )}

      {actions.copy && !actions.copy.error && (
        <p role="status" className={styles.copy}>
          Last copy, read {ago(actions.copy.asOf)}. Updating…
        </p>
      )}
      {(actions.can('review') || merge) && <div className={styles.bottomBar}>{mainActions}</div>}

      <MergeDialog kind={merging} pull={pull} actions={actions} onClose={() => setMerging(null)} />
      <ReviewDialog open={isReviewing} onClose={() => setIsReviewing(false)} actions={actions} review={review} />
      <Dialog open={isClosing} onOpenChange={setIsClosing}>
        <DialogContent
          title={`Close #${pull.number}?`}
          description={`It is closed on ${host} as ${actions.account?.name ?? 'you'}, without being merged. Its branch stays, and it can be reopened.`}
          className={styles.confirm}
        >
          <AccountChanged from={actions.account} to={actions.accountChangedTo} onAccept={actions.acceptAccount} />
          <div className={styles.confirmActions}>
            <Button type="button" variant="ghost" size="sm" onClick={() => setIsClosing(false)}>
              Cancel
            </Button>
            <Button
              type="button"
              variant="danger"
              size="sm"
              disabled={actions.isBusy}
              onClick={() => {
                setIsClosing(false)
                void actions.run({ kind: 'close' })
              }}
            >
              Close pull request
            </Button>
          </div>
        </DialogContent>
      </Dialog>
    </>
  )
}

/** One pull request: its conversation and state, or its changes. */
export function PullRequestPage({
  pullRequestId,
  tab,
  file,
  onOpenNavigation,
}: {
  pullRequestId: string
  tab: PullTab
  /** A file to go to in the diff. */
  file?: string
  onOpenNavigation: () => void
}) {
  const navigate = useNavigate()
  const pull = useQuery(pullRequestQuery(pullRequestId))
  const missing = pull.error instanceof NotFoundError
  // Not from an earlier visit either, once it is no longer shown here.
  if (pull.data && !missing) {
    return (
      <div className={styles.page}>
        <Loaded key={pull.data.id} pull={pull.data} tab={tab} file={file} onOpenNavigation={onOpenNavigation} />
      </div>
    )
  }
  return (
    <div className={styles.page}>
      <header className={styles.header}>
        <Button variant="ghost" size="sm" iconOnly className={styles.menuButton} aria-label="Open navigation" onClick={onOpenNavigation}>
          <Icon icon={Menu01Icon} size={18} />
        </Button>
        <nav aria-label="Breadcrumb" className={styles.crumbs}>
          <Link to="/pull-requests" className={styles.back} aria-label="Back to pull requests">
            <Icon icon={ArrowLeft01Icon} size={16} />
            <span>Pull requests</span>
          </Link>
        </nav>
      </header>
      {pull.isPending ? (
        <div className={styles.scroll} aria-busy="true" aria-label="Loading pull request">
          <div className={styles.layout} aria-hidden="true">
            <div className={styles.head}>
              <span className={styles.placeholder} style={{ width: '62%', height: 20 }} />
              <span className={styles.placeholder} style={{ width: '36%', marginTop: 8 }} />
              <span className={styles.placeholder} style={{ width: '88%', marginTop: 20 }} />
              <span className={styles.placeholder} style={{ width: '74%', marginTop: 8 }} />
            </div>
          </div>
        </div>
      ) : (
        <EmptyState
          className={styles.state}
          icon={<Icon icon={missing ? Search01Icon : AlertCircleIcon} size={20} />}
          title={missing ? 'Pull request not found' : 'This pull request could not be loaded'}
          description={missing ? 'Its repository may no longer be shown here, or the link may be wrong.' : 'Check your connection, then try again.'}
          action={
            <Button size="sm" variant="secondary" onClick={() => (missing ? void navigate({ to: '/pull-requests' }) : void pull.refetch())}>
              {missing ? 'Back to pull requests' : 'Try again'}
            </Button>
          }
        />
      )}
    </div>
  )
}
