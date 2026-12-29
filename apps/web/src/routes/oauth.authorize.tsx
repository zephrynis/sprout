import { IconPlugConnected } from '@tabler/icons-react'
import { useMutation, useQuery } from '@tanstack/react-query'
import { createFileRoute, redirect } from '@tanstack/react-router'
import { useState } from 'react'
import { AuthButton, AuthLink } from '@/components/auth/auth-button'
import { AuthLayout } from '@/components/auth/auth-layout'
import { Checkbox } from '@/components/ui/checkbox/checkbox'
import { SkeletonBlock } from '@/components/ui/skeleton-block'
import { ApiError, api, type ConnectRequest } from '@/lib/api/client'
import { sessionQuery, workspacesQuery } from '@/lib/api/queries'
import { useSession } from '@/lib/session'

/**
 * Where an app (such as an MCP client) sends someone to connect it to Sprout. Asks the
 * signed-in user to approve, then sends them back to the app.
 */
export const Route = createFileRoute('/oauth/authorize')({
  beforeLoad: async ({ context }) => {
    if (!(await context.queryClient.ensureQueryData(sessionQuery))) {
      // Come back here, with the app's request intact, once signed in.
      throw redirect({
        to: '/sign-in',
        search: { redirect: window.location.pathname + window.location.search },
      })
    }
  },
  component: AuthorizePage,
})

/**
 * The app's request, read straight from the address: the router would turn values that look
 * like numbers or JSON into something other than the text the app sent.
 */
function readRequest() {
  const params = new URLSearchParams(window.location.search)
  const request: ConnectRequest = {
    clientId: params.get('client_id') ?? '',
    redirectUri: params.get('redirect_uri') ?? '',
    responseType: params.get('response_type') ?? '',
    codeChallenge: params.get('code_challenge') ?? '',
    codeChallengeMethod: params.get('code_challenge_method') ?? '',
  }
  return { request, state: params.get('state') ?? undefined }
}

function AuthorizePage() {
  const session = useSession()
  const [{ request, state }] = useState(readRequest)
  const check = useQuery({
    queryKey: ['connect-request', request],
    queryFn: () => api.checkConnectRequest(request),
    retry: false,
    staleTime: Infinity,
  })
  const workspaces = useQuery(workspacesQuery)
  const [chosen, setChosen] = useState<string | null>(null)
  const workspaceId = chosen ?? session?.workspace.id ?? ''
  /** Never ticked for them: it lets the app spend their Claude plan, and nothing asks them again. */
  const [mayStartRuns, setMayStartRuns] = useState(false)
  /** Set once we start leaving for the app, so the buttons stay disabled while the browser goes. */
  const [leaving, setLeaving] = useState(false)

  function leave(url: string) {
    setLeaving(true)
    window.location.assign(url)
  }

  const approve = useMutation({
    mutationFn: () => api.approveConnectRequest({ ...request, workspaceId, mayStartRuns, state }),
    onSuccess: ({ redirectTo }) => leave(redirectTo),
  })

  /** Tells the app the user said no, the way OAuth expects. Only used once the request checked out. */
  function deny() {
    const back = new URL(request.redirectUri)
    back.searchParams.set('error', 'access_denied')
    if (state !== undefined) back.searchParams.set('state', state)
    leave(back.href)
  }

  if (check.isPending) {
    return (
      <AuthLayout title="Connecting an app" description="This only takes a moment.">
        <SkeletonBlock label="Checking the request" className="h-9" />
      </AuthLayout>
    )
  }

  if (check.isError) {
    const refused = check.error instanceof ApiError && check.error.status === 400
    return (
      <AuthLayout
        title={refused ? 'This app cannot be connected' : 'The request could not be checked'}
        description={refused ? check.error.message : 'Check your connection and try again.'}
      >
        {refused ? (
          <AuthLink to="/">Go to Sprout</AuthLink>
        ) : (
          <AuthButton onClick={() => check.refetch()}>Try again</AuthButton>
        )}
      </AuthLayout>
    )
  }

  const appName = check.data.client.name
  const options = workspaces.data ?? (session ? [session.workspace] : [])
  const workspaceName = options.find((workspace) => workspace.id === workspaceId)?.name

  return (
    <AuthLayout
      title={`Connect ${appName} to Sprout?`}
      description={`Signed in as ${session?.user.name} (${session?.user.email}).`}
    >
      <div className="flex flex-col gap-5">
        <div className="flex gap-3 rounded-lg border bg-muted/30 p-3 text-sm">
          <IconPlugConnected className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
          <div className="flex flex-col gap-1">
            <p>
              <strong className="font-medium">{appName}</strong> will be able to act as you in{' '}
              {workspaceName ? <strong className="font-medium">{workspaceName}</strong> : 'one workspace'}:
              read, create and change its issues and comments, and read your notifications.
            </p>
            <p className="text-muted-foreground">
              Sprout cannot verify who made this app; the name is what the app calls itself. Only
              continue if you just asked an app to connect. You will be sent back to{' '}
              {check.data.returnsTo}.
            </p>
          </div>
        </div>

        {options.length > 1 && (
          <div className="flex flex-col gap-1.5">
            <label htmlFor="connect-workspace" className="text-sm font-medium">
              Workspace
            </label>
            <select
              id="connect-workspace"
              value={workspaceId}
              onChange={(event) => setChosen(event.target.value)}
              className="h-9 rounded-md border bg-background px-2 text-sm outline-none focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50"
            >
              {options.map((workspace) => (
                <option key={workspace.id} value={workspace.id}>
                  {workspace.name}
                </option>
              ))}
            </select>
          </div>
        )}

        <Checkbox
          label="Also let it start Sprout’s agents"
          description="It can then start them without asking you each time. Agents use up your Claude allowance, and can push code, open draft pull requests and post reviews with your code host account. You can turn this off at any time in your account settings."
          checked={mayStartRuns}
          disabled={approve.isPending || leaving}
          onCheckedChange={(checked) => setMayStartRuns(checked === true)}
        />

        {approve.isError && (
          <p role="alert" className="text-sm text-destructive">
            {approve.error instanceof ApiError && approve.error.status === 400
              ? approve.error.message
              : 'The app could not be connected. Try again.'}
          </p>
        )}

        <div className="flex gap-2">
          <AuthButton className="flex-1" disabled={approve.isPending || leaving} onClick={deny}>
            Cancel
          </AuthButton>
          <AuthButton
            primary
            className="flex-1"
            disabled={!workspaceId || approve.isPending || leaving}
            onClick={() => approve.mutate()}
          >
            {approve.isPending || leaving ? 'Connecting…' : 'Allow'}
          </AuthButton>
        </div>
        <p className="text-center text-xs text-muted-foreground">
          You can disconnect it at any time in account settings, under Security & access.
        </p>
      </div>
    </AuthLayout>
  )
}
