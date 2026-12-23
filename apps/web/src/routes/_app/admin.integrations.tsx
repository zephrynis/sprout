import { createFileRoute } from '@tanstack/react-router'
import { AdminIntegrationsPage } from '@/components/connections/admin-integrations-page'
import { readReturnSearch } from '@/components/connections/notice'

export const Route = createFileRoute('/_app/admin/integrations')({
  validateSearch: readReturnSearch,
  component: function Page() {
    const navigate = Route.useNavigate()
    return <AdminIntegrationsPage result={Route.useSearch()} onDismiss={() => void navigate({ search: {}, replace: true })} />
  },
})
