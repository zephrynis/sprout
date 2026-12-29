import {
  ArrowUpRight01Icon,
  GitPullRequestClosedIcon,
  GitPullRequestDraftIcon,
  RefreshIcon,
  Search01Icon,
} from '@hugeicons/core-free-icons'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useNavigate } from '@tanstack/react-router'
import { Suspense, lazy, useEffect, useState } from 'react'
import {
  BackLink,
  BottomActions,
  CrumbSeparator,
  CurrentCrumb,
  DetailHeader,
  DetailLoading,
  DetailPage,
  HeaderActions,
  HeaderMenuButton,
  Placeholder,
  detailState,
  detailTitle,
} from '@/components/page/detail-page'
import { PageNotice } from '@/components/page/page-notice'
import { ActionItem, ActionMenu, ActionSeparator } from '@/components/ui/action-menu'
import { Button } from '@/components/ui/button/button'
import { ConfirmDialog } from '@/components/ui/confirm-dialog'
import { EmptyState } from '@/components/ui/empty-state/empty-state'
import { ErrorState } from '@/components/ui/error-state'
import { Icon } from '@/components/ui/lib/icons'
import SegmentedControl from '@/components/ui/segmented-control/segmented-control'
import { NotFoundError, messageOf } from '@/lib/api/client'
import { type PullRequest, type PullRequestSummary, preloadFiles, pullRequestQuery, useRefreshPullRequest } from '@/lib/api/pull-requests'
import { usePullRequest, useSyncStatus } from '@/lib/sync'
import { AccountChanged, ActingAs } from './acting-as'
import { GuideTab } from './guide-tab'
import { loadDiffTab } from './load-diff-tab'
import { MergeDialog, type MergeKind } from './merge-dialog'
import { Overview, PullFacts } from './overview'
import styles from './pull-request-page.module.css'
import { ReviewDialog } from './review-dialog'
import { useReviewDraft } from './review-draft'
import { usePull } from './use-pull'

const DiffTab = lazy(() => loadDiffTab().then((module) => ({ default: module.DiffTab })))

/** Changes to more files than this are only fetched when someone opens them: each fifty cost the host a request. */
const PRELOAD_FILES = 300
/** For people who asked their browser to be careful with data. */
const savesData = () => (navigator as { connection?: { saveData?: boolean } }).connection?.saveData === true

export type PullTab = 'overview' | 'guide' | 'diff'

/** `pull` is undefined while nothing is known about it. */
function Crumbs({ pull }: { pull?: PullRequestSummary }) {
  return (
    <>
      <BackLink to="/pull-requests" aria-label="Back to pull requests">
        Pull requests
      </BackLink>
      {pull && (
        <>
          <CrumbSeparator />
          <span className={styles.crumbRepository} title={pull.repository.name}>
            {pull.repository.name}
          </span>
          <CurrentCrumb>#{pull.number}</CurrentCrumb>
        </>
      )}
    </>
  )
}

/** While it is being read: what the copy of the workspace has of it. */
function Loading({ pullRequestId, tab }: { pullRequestId: string; tab: PullTab }) {
  const known = usePullRequest(pullRequestId)
  return (
    <DetailPage title={known ? `#${known.number} ${known.title}` : 'Pull request'}>
      <DetailHeader isFull crumbs={<Crumbs pull={known} />} />
      <DetailLoading
        label="Loading pull request"
        head={
          known &&
          tab === 'overview' && (
            <>
              <h1 className={detailTitle}>{known.title}</h1>
              <PullFacts pull={known} />
              <div className={styles.loadingText}>
                <Placeholder width="92%" />
                <Placeholder width="78%" />
              </div>
            </>
          )
        }
      />
    </DetailPage>
  )
}

function Loaded({ pull, tab, file }: { pull: PullRequest; tab: PullTab; file?: string }) {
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
  const isComplete = actions.acting !== null
  const isSmall = pull.changedFiles !== null && pull.changedFiles <= PRELOAD_FILES
  useEffect(() => {
    if (tab !== 'overview' || !isComplete || !isSmall || savesData()) return
    const soon = window.setTimeout(() => {
      // If either fails, opening the tab tries again and says so.
      loadDiffTab().catch(() => {})
      preloadFiles(queryClient, pull.id)
    }, 300)
    return () => window.clearTimeout(soon)
  }, [tab, isComplete, isSmall, queryClient, pull.id, actions.seenSha])

  const setTab = (next: string) =>
    void navigate({
      to: '/pull-requests/$pullRequestId',
      params: { pullRequestId: pull.id },
      search: next === 'overview' ? {} : { tab: next as PullTab },
      replace: true,
    })

  const mainActions = (
    <>
      {actions.can('review') && (
        <Button size="sm" variant="secondary" disabled={actions.isBusy} onClick={() => setIsReviewing(true)}>
          {waiting > 0 ? `Review (${waiting})` : 'Review'}
        </Button>
      )}
      {merge && !pull.isMerging && (
        <Button
          size="sm"
          data-primary=""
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
      <DetailHeader isFull crumbs={<Crumbs pull={pull} />}>
        <SegmentedControl
          label="View"
          fullWidth
          className={styles.tabs}
          value={tab}
          onValueChange={setTab}
          options={[
            { value: 'overview', label: 'Overview' },
            { value: 'guide', label: 'Guide' },
            {
              value: 'diff',
              label: 'Diff',
              accessory: pull.changedFiles === null ? undefined : <span className={styles.tabCount}>{pull.changedFiles}</span>,
            },
          ]}
        />
        <div className={styles.headerActions}>
          <ActingAs pull={pull} actions={actions} />
          <HeaderActions>{mainActions}</HeaderActions>
          <ActionMenu label="More" trigger={<HeaderMenuButton label="More" />}>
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
      </DetailHeader>

      {actions.hasNewCommits && (
        <PageNotice action={{ label: 'Show the newest', onClick: actions.showNewest }}>
          New commits have arrived. What you see is the version from before them.
        </PageNotice>
      )}
      {actions.accountChangedTo && (
        <PageNotice tone="error" action={{ label: `Go on as ${actions.accountChangedTo.name}`, onClick: () => actions.acceptAccount(actions.accountChangedTo!) }}>
          You now act as {actions.accountChangedTo.name}, not {actions.account?.name}. Nothing can be sent from here until you agree to that.
        </PageNotice>
      )}
      {actions.notice && (
        <PageNotice tone={actions.notice.tone} onDismiss={() => actions.setNotice(null)}>
          {actions.notice.text}
        </PageNotice>
      )}

      {tab === 'overview' ? (
        <Overview pull={pull} actions={actions} onMerge={setMerging} />
      ) : tab === 'guide' ? (
        <GuideTab pull={pull} />
      ) : (
        <Suspense fallback={<p className={styles.loadingTab}>Loading…</p>}>
          <DiffTab pull={pull} actions={actions} review={review} openFile={file} />
        </Suspense>
      )}

      {(actions.can('review') || merge) && <BottomActions>{mainActions}</BottomActions>}

      <MergeDialog kind={merging} pull={pull} actions={actions} onClose={() => setMerging(null)} />
      <ReviewDialog open={isReviewing} onClose={() => setIsReviewing(false)} actions={actions} review={review} />
      <ConfirmDialog
        open={isClosing}
        onClose={() => setIsClosing(false)}
        title={`Close #${pull.number}?`}
        description={`It is closed on ${host} as ${actions.account?.name ?? 'you'}, without being merged. Its branch stays, and it can be reopened.`}
        confirmLabel="Close pull request"
        isDisabled={actions.isBusy}
        onConfirm={() => {
          setIsClosing(false)
          void actions.run({ kind: 'close' })
        }}
      >
        <AccountChanged from={actions.account} to={actions.accountChangedTo} onAccept={actions.acceptAccount} />
      </ConfirmDialog>
    </>
  )
}

/** One pull request: its conversation and state, a guide to it, or its changes. */
export function PullRequestPage({
  pullRequestId,
  tab,
  file,
}: {
  pullRequestId: string
  tab: PullTab
  /** A file to go to in the diff. */
  file?: string
}) {
  const navigate = useNavigate()
  const pull = useQuery(pullRequestQuery(pullRequestId, useSyncStatus().isLive))
  const missing = pull.error instanceof NotFoundError
  // Not from an earlier visit either, once it is no longer shown here.
  if (pull.data && !missing) {
    return (
      <DetailPage title={`#${pull.data.number} ${pull.data.title}`}>
        <Loaded key={pull.data.id} pull={pull.data} tab={tab} file={file} />
      </DetailPage>
    )
  }
  if (pull.isPending) return <Loading pullRequestId={pullRequestId} tab={tab} />
  return (
    <DetailPage title={missing ? 'Not found' : 'Pull request'}>
      <DetailHeader isFull crumbs={<Crumbs />} />
      {missing ? (
        <EmptyState
          className={detailState}
          icon={<Icon icon={Search01Icon} size={20} />}
          title="Pull request not found"
          description="Its repository may no longer be shown here, or the link may be wrong."
          action={
            <Button size="sm" variant="secondary" onClick={() => void navigate({ to: '/pull-requests' })}>
              Back to pull requests
            </Button>
          }
        />
      ) : (
        <ErrorState className={detailState} title="This pull request could not be loaded" onRetry={() => void pull.refetch()} />
      )}
    </DetailPage>
  )
}
