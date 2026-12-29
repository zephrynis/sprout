import { createFileRoute } from '@tanstack/react-router'
import { IssuePage } from '@/components/issues/issue-page'
import { isIssueId } from '@/components/issues/opened-issue'
import { useOpenedIssue } from '@/components/issues/use-opened-issue'
import { issueQuery } from '@/lib/api/queries'

export const Route = createFileRoute('/_app/issues/$issueKey')({
  // Its description and timeline, also while a link to it is only hovered. By its id, it may not have been created yet.
  loader: ({ context, params }) => {
    if (!isIssueId(params.issueKey)) void context.queryClient.prefetchQuery(issueQuery(params.issueKey))
  },
  component: Page,
})

function Page() {
  const { screen, address, id } = useOpenedIssue(Route.useParams().issueKey)
  // Keyed so a half-typed edit never carries over to another issue.
  return <IssuePage key={screen} address={address} id={id} />
}
