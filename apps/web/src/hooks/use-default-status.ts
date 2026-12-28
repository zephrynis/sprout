import { useQuery } from '@tanstack/react-query'
import { ISSUE_STATUS_LABEL } from '@/components/issues/issue-meta'
import { statusesQuery } from '@/lib/api/queries'
import type { IssueStatus } from '@/lib/types'

/** The name of the status that an issue gets when it is only moved to a category. */
export function useDefaultStatus(category: IssueStatus) {
  const statuses = useQuery(statusesQuery).data
  return statuses?.find((status) => status.category === category)?.name ?? ISSUE_STATUS_LABEL[category]
}
