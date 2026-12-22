import { createFileRoute, redirect } from '@tanstack/react-router'
import { IssuesPage } from '@/components/issues/issues-page'

/**
 * Every issue in the workspace, across teams.
 * Arc UI trial: /issues now opens the Arc Issues screen (/arc/issues), so there is one Issues page to review.
 */
export const Route = createFileRoute('/_app/issues/')({
  beforeLoad: () => {
    throw redirect({ to: '/arc/issues', replace: true })
  },
  component: () => <IssuesPage />,
})
