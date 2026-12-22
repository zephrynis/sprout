import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { createFileRoute, useNavigate } from '@tanstack/react-router'
import { AuthButton, AuthLink } from '@/components/auth/auth-button'
import { AuthLayout } from '@/components/auth/auth-layout'
import { SkeletonBlock } from '@/components/ui/skeleton-block'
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
        <SkeletonBlock label="Loading invite" className="h-9" />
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
          <AuthLink to="/">Go to Sprout</AuthLink>
        ) : (
          <AuthButton onClick={() => invite.refetch()}>Try again</AuthButton>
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
        <AuthButton primary disabled={accept.isPending} onClick={() => accept.mutate()}>
          {accept.isPending ? 'Joining…' : `Join ${workspaceName}`}
        </AuthButton>
      </AuthLayout>
    )
  }

  return (
    <AuthLayout
      title={`You're invited to ${workspaceName}`}
      description="Create an account to join, or sign in if you already have one."
    >
      <div className="flex flex-col gap-2">
        <AuthLink primary to="/sign-up" search={{ invite: token }}>
          Create an account
        </AuthLink>
        {/* After signing in, come back here to accept. */}
        <AuthLink to="/sign-in" search={{ redirect: `/invite/${token}` }}>
          I already have an account
        </AuthLink>
      </div>
    </AuthLayout>
  )
}
