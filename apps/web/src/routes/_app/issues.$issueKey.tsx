import { createFileRoute } from '@tanstack/react-router'
import { IssuePage } from '@/components/issues/issue-page'
import { useOpenNavigation } from '@/components/shell/app-shell'
import { issueQuery } from '@/lib/api/queries'

export const Route = createFileRoute('/_app/issues/$issueKey')({
  loader: ({ context, params, preload }) => {
    if (!preload) void context.queryClient.prefetchQuery(issueQuery(params.issueKey))
  },
  component: Page,
})

function Page() {
  return <IssuePage issueKey={Route.useParams().issueKey} onOpenNavigation={useOpenNavigation()} />
}
