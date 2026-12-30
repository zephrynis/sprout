import { createFileRoute } from '@tanstack/react-router'
import { PullRequestPage, type PullTab } from '@/components/pull-requests/pull-request-page'
import { loadDiffTab } from '@/components/pull-requests/load-diff-tab'
import { NotForGuests } from '@/components/shell/not-for-guests'
import { preloadPullRequest } from '@/lib/api/pull-requests'

export const Route = createFileRoute('/_app/pull-requests/$pullRequestId')({
  validateSearch: (search): { tab?: PullTab; file?: string } => ({
    ...(search.tab === 'diff' || search.tab === 'guide' ? { tab: search.tab } : {}),
    ...(typeof search.file === 'string' ? { file: search.file } : {}),
  }),
  // Only starts the reading: the page shows at once, and waits for its parts itself. Not for a link that
  // someone merely points at, because this costs the host requests.
  loader: ({ context, params, location, preload }) => {
    if (preload) return
    const isDiff = (location.search as { tab?: PullTab }).tab === 'diff'
    preloadPullRequest(context.queryClient, params.pullRequestId, { files: isDiff })
    // If this fails, the page tries again and says so.
    if (isDiff) loadDiffTab().catch(() => {})
  },
  component: Page,
})

function Page() {
  const { tab, file } = Route.useSearch()
  return (
    <NotForGuests>
      <PullRequestPage pullRequestId={Route.useParams().pullRequestId} tab={tab ?? 'overview'} file={file} />
    </NotForGuests>
  )
}
