import { createFileRoute } from '@tanstack/react-router'
import { PullRequestsPage } from '@/components/pull-requests/pull-requests-page'
import { useOpenNavigation } from '@/components/shell/app-shell'
import { type PullView, preloadPullRequests } from '@/lib/api/pull-requests'

const VIEWS: PullView[] = ['review', 'created', 'all']

export const Route = createFileRoute('/_app/pull-requests/')({
  validateSearch: (search): { view?: PullView } => {
    const view = VIEWS.find((one) => one === search.view)
    return view ? { view } : {}
  },
  loader: ({ context, location, preload }) => {
    if (!preload) preloadPullRequests(context.queryClient, (location.search as { view?: PullView }).view)
  },
  component: Page,
})

function Page() {
  const navigate = Route.useNavigate()
  return (
    <PullRequestsPage
      view={Route.useSearch().view}
      onView={(view) => void navigate({ search: { view }, replace: true })}
      onOpenNavigation={useOpenNavigation()}
    />
  )
}
