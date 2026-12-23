import { createFileRoute } from '@tanstack/react-router'
import { PullRequestPage, type PullTab } from '@/components/pull-requests/pull-request-page'
import { useOpenNavigation } from '@/components/shell/app-shell'

export const Route = createFileRoute('/_app/pull-requests/$pullRequestId')({
  validateSearch: (search): { tab?: PullTab; file?: string } => ({
    ...(search.tab === 'diff' ? { tab: 'diff' as const } : {}),
    ...(typeof search.file === 'string' ? { file: search.file } : {}),
  }),
  component: Page,
})

function Page() {
  const { tab, file } = Route.useSearch()
  return (
    <PullRequestPage pullRequestId={Route.useParams().pullRequestId} tab={tab ?? 'overview'} file={file} onOpenNavigation={useOpenNavigation()} />
  )
}
