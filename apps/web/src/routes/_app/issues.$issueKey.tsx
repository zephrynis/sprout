import { IconChevronRight } from '@tabler/icons-react'
import { useQuery } from '@tanstack/react-query'
import { Link, createFileRoute } from '@tanstack/react-router'
import { IssueDetail } from '@/components/inbox/issue-detail'
import { EmptyState, ErrorState, PageHeader } from '@/components/states'
import { TeamIcon } from '@/components/team-icon'
import { Button } from '@/components/ui/button'
import { Skeleton } from '@/components/ui/skeleton'
import { NotFoundError } from '@/lib/api/client'
import { issueQuery, teamsQuery, useAddComment, useUpdateIssue } from '@/lib/api/queries'
import type { Issue } from '@/lib/inbox-data'

export const Route = createFileRoute('/_app/issues/$issueKey')({
  component: IssuePage,
})

function IssuePage() {
  const { issueKey } = Route.useParams()
  const issue = useQuery(issueQuery(issueKey))

  if (issue.isPending) return <IssuePageSkeleton issueKey={issueKey} />

  if (issue.isError) {
    return (
      <>
        <PageHeader>
          <span className="text-muted-foreground tabular-nums">{issueKey}</span>
        </PageHeader>
        {issue.error instanceof NotFoundError ? (
          <EmptyState
            title="Issue not found"
            description={`There is no issue called ${issueKey}. It may have been deleted, or the link may be wrong.`}
            action={
              <Button asChild variant="outline" size="sm">
                <Link to="/inbox">Go to inbox</Link>
              </Button>
            }
          />
        ) : (
          <ErrorState onRetry={() => issue.refetch()} />
        )}
      </>
    )
  }

  // Keyed so half-typed edits never carry over to another issue.
  return <LoadedIssue key={issue.data.key} issue={issue.data} />
}

function LoadedIssue({ issue }: { issue: Issue }) {
  const team = useQuery(teamsQuery).data?.find((candidate) => candidate.id === issue.teamId)
  const updateIssue = useUpdateIssue(issue.key)

  const addComment = useAddComment(issue.key)
  const failed = updateIssue.isError || addComment.isError

  return (
    <>
      <PageHeader>
        <nav aria-label="Breadcrumb" className="flex min-w-0 items-center gap-1.5">
          {team && (
            <>
              <Link
                to="/teams/$teamId/issues"
                params={{ teamId: team.id }}
                className="flex min-w-0 items-center gap-2 text-muted-foreground hover:text-foreground"
              >
                <TeamIcon team={team} />
                <span className="truncate">{team.name}</span>
              </Link>
              <IconChevronRight aria-hidden="true" className="size-3.5 shrink-0 text-muted-foreground" />
            </>
          )}
          <span className="shrink-0 font-medium tabular-nums">{issue.key}</span>
        </nav>
        {failed && (
          <p role="alert" className="ml-auto text-destructive">
            Your last change could not be saved.
          </p>
        )}
      </PageHeader>
      <div className="flex-1 overflow-y-auto">
        <IssueDetail
          issue={issue}
          onChange={(patch) => updateIssue.mutate(patch)}
          onAddComment={(body, attachments) => addComment.mutate({ body, attachments })}
          onReply={(parentId, body, attachments) =>
            addComment.mutate({ body, attachments, parentId })
          }
        />
      </div>
    </>
  )
}

function IssuePageSkeleton({ issueKey }: { issueKey: string }) {
  return (
    <>
      <PageHeader>
        <span className="text-muted-foreground tabular-nums">{issueKey}</span>
      </PageHeader>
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
    </>
  )
}
