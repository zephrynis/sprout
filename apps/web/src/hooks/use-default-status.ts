import { ISSUE_STATUS_LABEL } from '@/components/issues/issue-meta'
import { useStatuses } from '@/lib/sync'
import type { IssueStatus } from '@/lib/types'

/** The name of the status that an issue gets when it is only moved to a category. */
export function useDefaultStatus(category: IssueStatus) {
  return useStatuses()?.find((status) => status.category === category)?.name ?? ISSUE_STATUS_LABEL[category]
}
