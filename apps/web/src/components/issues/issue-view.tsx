import { useQuery } from '@tanstack/react-query'
import { Link } from '@tanstack/react-router'
import { IssueDetail } from '@/components/inbox/issue-detail'
import { EmptyState, ErrorState } from '@/components/states'
import { Button } from '@/components/ui/button'
import { Skeleton } from '@/components/ui/skeleton'
import { NotFoundError } from '@/lib/api/client'
import { issueQuery, useAddComment, useUpdateIssue } from '@/lib/api/queries'
import type { Issue } from '@/lib/inbox-data'

/**
 * Loads an issue by key and shows it, editable, with its loading, missing and
 * error states. Used by the issue page and by the inbox's detail pane.
 */
export function IssueView({ issueKey }: { issueKey: string }) {
  const issue = useQuery(issueQuery(issueKey))

  if (issue.isPending) return <IssueViewSkeleton />
  if (issue.isError) {
    return issue.error instanceof NotFoundError ? (
      <EmptyState
        title="Issue not found"
        description={`There is no issue called ${issueKey}. It may have been deleted, or the link may be wrong.`}
        action={
          <Button asChild variant="outline" size="sm">
            <Link to="/issues">Go to issues</Link>
          </Button>
        }
      />
    ) : (
      <ErrorState onRetry={() => issue.refetch()} />
    )
  }
  // Keyed so half-typed edits never carry over to another issue.
  return <LoadedIssue key={issue.data.key} issue={issue.data} />
}

function LoadedIssue({ issue }: { issue: Issue }) {
  const updateIssue = useUpdateIssue(issue.key)
  const addComment = useAddComment(issue.key)

  return (
    <div className="flex-1 overflow-y-auto">
      {(updateIssue.isError || addComment.isError) && (
        <p role="alert" className="border-b bg-destructive/10 px-6 py-2 text-sm text-destructive">
          Your last change could not be saved. Check your connection and try again.
        </p>
      )}
      <IssueDetail
        issue={issue}
        onChange={(patch) => updateIssue.mutate(patch)}
        onAddComment={(body, attachments) => addComment.mutate({ body, attachments })}
        onReply={(parentId, body, attachments) => addComment.mutate({ body, attachments, parentId })}
      />
    </div>
  )
}

function IssueViewSkeleton() {
  return (
    <div aria-busy="true" aria-label="Loading issue" className="@container flex-1 overflow-hidden">
      <div className="flex flex-col @2xl:flex-row">
        <div className="mx-auto flex w-full max-w-3xl flex-1 flex-col gap-4 p-6">
          <Skeleton className="h-7 w-2/3" />
          <Skeleton className="h-4 w-full" />
          <Skeleton className="h-4 w-5/6" />
          <Skeleton className="mt-6 h-3.5 w-16" />
          <Skeleton className="h-4 w-1/2" />
          <Skeleton className="h-4 w-2/5" />
        </div>
        <div className="flex w-full shrink-0 flex-col gap-4 p-6 @2xl:w-80 @2xl:border-l">
          {Array.from({ length: 6 }, (_, index) => (
            <Skeleton key={index} className="h-5 w-full" />
          ))}
        </div>
      </div>
    </div>
  )
}
