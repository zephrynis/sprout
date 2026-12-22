import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Link, createFileRoute, useNavigate } from '@tanstack/react-router'
import { AuthLayout } from '@/components/auth/auth-layout'
import { Button } from '@/components/ui/button'
import { Skeleton } from '@/components/ui/skeleton'
import { NotFoundError, api } from '@/lib/api/client'
import { inviteQuery, sessionQuery } from '@/lib/api/queries'

/** Where an invite link lands. Works signed in or out. */
export const Route = createFileRoute('/invite/$token')({
  component: InvitePage,
})

function InvitePage() {
  const { token } = Route.useParams()
  const invite = useQuery(inviteQuery(token))
  const session = useQuery(sessionQuery)
  const queryClient = useQueryClient()
  const navigate = useNavigate()

  const accept = useMutation({
    mutationFn: () => api.acceptInvite(token),
    onSuccess: async (next) => {
      // Everything cached belongs to the workspace the user was in before.
      queryClient.clear()
      queryClient.setQueryData(sessionQuery.queryKey, next)
      await navigate({ to: '/inbox' })
    },
  })

  if (invite.isPending || session.isPending) {
    return (
      <AuthLayout title="Checking your invite" description="This only takes a moment.">
        <Skeleton aria-busy="true" aria-label="Loading invite" className="h-9" />
      </AuthLayout>
    )
  }

  if (invite.isError) {
    const expired = invite.error instanceof NotFoundError
    return (
      <AuthLayout
        title={expired ? 'This invite is no longer valid' : 'The invite could not be checked'}
        description={
          expired
            ? 'It may have expired or been revoked. Ask whoever sent it for a new link.'
            : 'Check your connection and try again.'
        }
      >
        {expired ? (
          <Button asChild variant="outline" size="lg">
            <Link to="/">Go to Sprout</Link>
          </Button>
        ) : (
          <Button variant="outline" size="lg" onClick={() => invite.refetch()}>
            Try again
          </Button>
        )}
      </AuthLayout>
    )
  }

  const workspaceName = invite.data.workspace.name

  if (session.data) {
    return (
      <AuthLayout
        title={`Join ${workspaceName}`}
        description={`You are signed in as ${session.data.user.email}.`}
      >
        {accept.isError && (
          <p role="alert" className="text-center text-sm text-destructive">
            You could not be added to the workspace. Try again.
          </p>
        )}
        <Button size="lg" disabled={accept.isPending} onClick={() => accept.mutate()}>
          {accept.isPending ? 'Joining…' : `Join ${workspaceName}`}
        </Button>
      </AuthLayout>
    )
  }

  return (
    <AuthLayout
      title={`You're invited to ${workspaceName}`}
      description="Create an account to join, or sign in if you already have one."
    >
      <div className="flex flex-col gap-2">
        <Button asChild size="lg">
          <Link to="/sign-up" search={{ invite: token }}>
            Create an account
          </Link>
        </Button>
        <Button asChild variant="outline" size="lg">
          {/* After signing in, come back here to accept. */}
          <Link to="/sign-in" search={{ redirect: `/invite/${token}` }}>
            I already have an account
          </Link>
        </Button>
      </div>
    </AuthLayout>
  )
}
