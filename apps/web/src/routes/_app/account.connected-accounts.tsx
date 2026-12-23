import { createFileRoute } from '@tanstack/react-router'
import { ConnectedAccountsPage } from '@/components/connections/connected-accounts-page'
import { readReturnSearch } from '@/components/connections/notice'

export const Route = createFileRoute('/_app/account/connected-accounts')({
  validateSearch: readReturnSearch,
  component: function Page() {
    const navigate = Route.useNavigate()
    return <ConnectedAccountsPage result={Route.useSearch()} onDismiss={() => void navigate({ search: {}, replace: true })} />
  },
})
