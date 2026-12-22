import { IconChevronRight, IconDots, IconTrashFilled } from '@tabler/icons-react'
import { useQuery } from '@tanstack/react-query'
import { Link, createFileRoute, redirect, useNavigate } from '@tanstack/react-router'
import { useState } from 'react'
import { IssueView } from '@/components/issues/issue-view'
import { PageHeader } from '@/components/states'
import { TeamIcon } from '@/components/team-icon'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import { issueQuery, teamsQuery, useDeleteIssue } from '@/lib/api/queries'

/** Arc UI trial: an issue now opens in the Arc issue screen (/arc/issues/$issueKey). */
export const Route = createFileRoute('/_app/issues/$issueKey')({
  beforeLoad: ({ params }) => {
    throw redirect({ to: '/arc/issues/$issueKey', params: { issueKey: params.issueKey }, replace: true })
  },
  component: IssuePage,
})

function IssuePage() {
  const { issueKey } = Route.useParams()
  const navigate = useNavigate()
  // Shares its cache entry with <IssueView>, so this does not fetch twice.
  const issue = useQuery(issueQuery(issueKey)).data
  const team = useQuery(teamsQuery).data?.find((candidate) => candidate.id === issue?.teamId)
  const deleteIssue = useDeleteIssue(issueKey)
  const [confirmingDelete, setConfirmingDelete] = useState(false)

  function confirmDelete() {
    deleteIssue.mutate(undefined, {
      onSuccess: () =>
        team
          ? navigate({ to: '/teams/$teamKey/issues', params: { teamKey: team.key } })
          : navigate({ to: '/issues' }),
    })
  }

  return (
    <>
      <PageHeader>
        <nav aria-label="Breadcrumb" className="flex min-w-0 items-center gap-1.5">
          {team && (
            <>
              <Link
                to="/teams/$teamKey/issues"
                params={{ teamKey: team.key }}
                className="flex min-w-0 items-center gap-2 text-muted-foreground hover:text-foreground"
              >
                <TeamIcon team={team} />
                <span className="truncate">{team.name}</span>
              </Link>
              <IconChevronRight aria-hidden="true" className="size-3.5 shrink-0 text-muted-foreground" />
            </>
          )}
          <span className="shrink-0 font-medium tabular-nums">{issueKey}</span>
        </nav>
        {issue && (
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button
                variant="ghost"
                size="icon-sm"
                aria-label="Issue actions"
                className="text-muted-foreground"
              >
                <IconDots />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="start" className="min-w-44">
              <DropdownMenuItem variant="destructive" onSelect={() => setConfirmingDelete(true)}>
                <IconTrashFilled />
                Delete issue
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        )}
      </PageHeader>

      <IssueView issueKey={issueKey} />

      <Dialog open={confirmingDelete} onOpenChange={setConfirmingDelete}>
        <DialogContent className="sm:max-w-sm">
          <DialogHeader>
            <DialogTitle>Delete {issueKey}?</DialogTitle>
            <DialogDescription>
              This permanently deletes the issue along with its comments and activity. It cannot be
              undone.
            </DialogDescription>
          </DialogHeader>
          {deleteIssue.isError && (
            <p role="alert" className="text-sm text-destructive">
              The issue could not be deleted. Try again.
            </p>
          )}
          <DialogFooter>
            <Button variant="outline" onClick={() => setConfirmingDelete(false)}>
              Cancel
            </Button>
            <Button variant="destructive" disabled={deleteIssue.isPending} onClick={confirmDelete}>
              {deleteIssue.isPending ? 'Deleting…' : 'Delete issue'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  )
}
