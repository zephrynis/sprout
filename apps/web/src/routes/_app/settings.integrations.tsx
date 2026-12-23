import { createFileRoute } from '@tanstack/react-router'
import { WorkspaceIntegrationsPage } from '@/components/connections/workspace-integrations-page'
import { readReturnSearch } from '@/components/connections/notice'

export const Route = createFileRoute('/_app/settings/integrations')({
  validateSearch: readReturnSearch,
  component: function Page() {
    const navigate = Route.useNavigate()
    return <WorkspaceIntegrationsPage result={Route.useSearch()} onDismiss={() => void navigate({ search: {}, replace: true })} />
  },
})
