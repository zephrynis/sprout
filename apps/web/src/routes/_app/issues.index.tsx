import { createFileRoute } from '@tanstack/react-router'
import { IssuesPage } from '@/components/issues/issues-page'

/** Every issue in the workspace, across teams. */
export const Route = createFileRoute('/_app/issues/')({
  component: () => <IssuesPage />,
})
