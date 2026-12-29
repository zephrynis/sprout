import { IssueListLoading } from '@/components/issues/issue-list'
import { DetailLoading } from '@/components/page/detail-page'

export function LoadingProject() {
  return (
    <DetailLoading label="Loading project">
      <div className="@container">
        <IssueListLoading groups={[4]} />
      </div>
    </DetailLoading>
  )
}
