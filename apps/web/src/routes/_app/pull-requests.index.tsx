import { createFileRoute } from '@tanstack/react-router'
import { PullRequestsPage } from '@/components/pull-requests/pull-requests-page'
import { type PullView, hostAccountQuery } from '@/lib/api/pull-requests'

const VIEWS: PullView[] = ['review', 'created', 'all']

export const Route = createFileRoute('/_app/pull-requests/')({
  validateSearch: (search): { view?: PullView } => {
    const view = VIEWS.find((one) => one === search.view)
    return view ? { view } : {}
  },
  loader: ({ context, preload }) => {
    if (!preload) void context.queryClient.prefetchQuery(hostAccountQuery)
  },
  component: Page,
})

function Page() {
  const navigate = Route.useNavigate()
  return (
    <PullRequestsPage
      view={Route.useSearch().view}
      onView={(view) => void navigate({ search: { view }, replace: true })}
    />
  )
}
