import { createFileRoute } from '@tanstack/react-router'
import { changeIssueSearch, readIssueSearch } from '@/components/issues/issue-search'
import { IssuesPage } from '@/components/issues/issues-page'

export const Route = createFileRoute('/_app/issues/')({
  validateSearch: readIssueSearch,
  component: Page,
})

function Page() {
  const navigate = Route.useNavigate()
  return (
    <IssuesPage
      search={Route.useSearch()}
      onSearch={(change) => void navigate({ search: (current) => changeIssueSearch(current, change), replace: true, resetScroll: false })}
    />
  )
}
