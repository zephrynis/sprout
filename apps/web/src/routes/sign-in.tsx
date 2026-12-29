import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Link, createFileRoute, redirect, useRouter } from '@tanstack/react-router'
import { useRef, useState, type FormEvent } from 'react'
import { AuthButton } from '@/components/auth/auth-button'
import { AuthLayout } from '@/components/auth/auth-layout'
import styles from '@/components/auth/auth-layout.module.css'
import { SsoButtons } from '@/components/auth/sso-buttons'
import { Field } from '@/components/ui/field'
import { ApiError, api } from '@/lib/api/client'
import { authConfigQuery, inviteQuery, sessionQuery } from '@/lib/api/queries'
import { sync } from '@/lib/sync/browser'
import { validateEmail } from '@/lib/validate-email'

interface SignInSearch {
  /** In-app address to return to after signing in. */
  redirect?: string
  /** Why a single sign-on attempt did not complete; set by the API when it sends people back here. */
  error?: string
}

/** What to say for each reason a single sign-on attempt can fail. */
const SSO_ERRORS: Record<string, string> = {
  provider_unavailable: 'That sign-in provider could not be reached. Try again, or ask an administrator to check its settings.',
  provider_denied: 'Sign-in was cancelled or refused at the provider.',
  sign_in_expired: 'That sign-in attempt expired or was already used. Try again.',
  sign_in_failed: 'The provider signed you in, but Sprout could not confirm it. Try again, or ask an administrator to check the provider settings.',
  email_missing: 'The provider did not share your email address, which Sprout needs.',
  email_unverified: 'A Sprout account with your email exists, but the provider has not verified that address. Verify it there, or sign in with your password.',
  no_account: 'You do not have a Sprout account yet. Ask an administrator to add you.',
  invite_required: 'Sign-ups are closed. Ask someone for an invite link to their workspace.',
  no_workspace: 'Your account does not belong to a workspace. Ask someone for an invite link.',
}

/** Only follow redirects that stay inside the app; anything else falls back to the inbox. */
function safeRedirect(target: string | undefined) {
  return target && target.startsWith('/') && !target.startsWith('//') ? target : '/inbox'
}

/** The token, when signing in is a stop on the way to an invite link. */
const inviteIn = (target: string | undefined) => /^\/invite\/([\w-]+)$/.exec(target ?? '')?.[1]

export const Route = createFileRoute('/sign-in')({
  validateSearch: (search: Record<string, unknown>): SignInSearch =>
    ({
      ...(typeof search.redirect === 'string' ? { redirect: search.redirect } : {}),
      ...(typeof search.error === 'string' ? { error: search.error } : {}),
    }),
  beforeLoad: async ({ context }) => {
    if (await context.queryClient.ensureQueryData(sessionQuery)) throw redirect({ to: '/inbox' })
  },
  component: SignInPage,
})

/**
 * Usually one step. Someone who was removed from their only workspace gets a second, to
 * create or join one: they are only signed in once they have a workspace to open.
 */
function SignInPage() {
  const search = Route.useSearch()
  const router = useRouter()
  const queryClient = useQueryClient()
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  /** Field errors are only shown once the form has been submitted. */
  const [submitted, setSubmitted] = useState(false)
  const [step, setStep] = useState<'account' | 'workspace'>('account')
  const [workspaceName, setWorkspaceName] = useState('')
  const logo = useRef<HTMLDivElement>(null)
  /** Where the logo sat on the first step, so the second step keeps it there. */
  const [logoTop, setLogoTop] = useState<number>()
  const inviteToken = inviteIn(search.redirect)
  const invite = useQuery({ ...inviteQuery(inviteToken ?? ''), enabled: inviteToken !== undefined })
  const config = useQuery(authConfigQuery).data
  const providers = config?.providers ?? []
  /** With passwords turned off, administrators can still ask for the form. */
  const [passwordRequested, setPasswordRequested] = useState(false)
  // Until the settings load (or if they cannot), offer the password form as before.
  const showPassword = (config?.allowPasswordSignIn ?? true) || passwordRequested

  const errors = {
    email: validateEmail(email),
    password: password ? undefined : 'Enter your password.',
    workspaceName: workspaceName.trim() ? undefined : 'Enter a name for your workspace.',
  }

  const signIn = useMutation({
    mutationFn: api.signIn,
    onSuccess: (session) => {
      queryClient.setQueryData(sessionQuery.queryKey, session)
      // The page they came from belongs to a workspace they are no longer in.
      router.history.push(step === 'workspace' ? '/inbox' : safeRedirect(search.redirect))
    },
    onError: (error) => {
      if (!(error instanceof ApiError) || error.code !== 'no_workspace') return
      // They were removed from the last one, whose copy may still be here.
      void sync.leave()
      setSubmitted(false)
      if (logo.current) setLogoTop(logo.current.getBoundingClientRect().top + window.scrollY)
      setStep('workspace')
    },
  })

  function submit(event: FormEvent) {
    event.preventDefault()
    setSubmitted(true)
    if (errors.email || errors.password) return
    signIn.mutate({ email: email.trim(), password })
  }

  function submitWorkspace(event: FormEvent) {
    event.preventDefault()
    setSubmitted(true)
    if (errors.workspaceName) return
    signIn.mutate({ email: email.trim(), password, workspaceName: workspaceName.trim() })
  }

  const signInError = signIn.isError && !(signIn.error instanceof ApiError && signIn.error.code === 'no_workspace') && (
    <p role="alert" className="text-sm text-destructive">
      {signIn.error instanceof ApiError && signIn.error.status < 500
        ? signIn.error.message
        : 'Could not sign you in. Check your connection and try again.'}
    </p>
  )

  if (step === 'workspace') {
    const back = (
      <AuthButton
        type="button"
        disabled={signIn.isPending}
        onClick={() => {
          signIn.reset()
          setSubmitted(false)
          setLogoTop(undefined)
          setStep('account')
        }}
      >
        Back
      </AuthButton>
    )

    if (inviteToken !== undefined && !invite.isError) {
      const target = invite.data?.workspace.name ?? 'the workspace'
      return (
        <AuthLayout title={`Join ${target}`} description={`You are signing in as ${email.trim()}.`} logoTop={logoTop}>
          <div className={`${styles.step} flex flex-col gap-4`}>
            {signInError}
            <div className="flex gap-2">
              {back}
              <AuthButton
                primary
                autoFocus
                disabled={signIn.isPending}
                className="flex-1"
                onClick={() => signIn.mutate({ email: email.trim(), password, inviteToken })}
              >
                {signIn.isPending ? 'Joining…' : `Join ${target}`}
              </AuthButton>
            </div>
          </div>
        </AuthLayout>
      )
    }

    if (config?.allowSignUp === false) {
      return (
        <AuthLayout
          title="You are not in a workspace"
          description="Ask someone for an invite link to their workspace, then open it to sign in."
          logoTop={logoTop}
        >
          <div className={`${styles.step} flex flex-col`}>{back}</div>
        </AuthLayout>
      )
    }

    return (
      <AuthLayout
        title="Create a workspace"
        description="Your account is not in a workspace. Create one to continue, or open an invite link to join someone else’s."
        logoTop={logoTop}
      >
        <form onSubmit={submitWorkspace} noValidate className={`${styles.step} flex flex-col gap-4`}>
          <Field
            label="Workspace name"
            autoComplete="organization"
            autoFocus
            placeholder="e.g. Acme"
            value={workspaceName}
            onChange={(event) => setWorkspaceName(event.target.value)}
            error={submitted ? errors.workspaceName : undefined}
          />
          {signInError}
          <div className="flex gap-2">
            {back}
            <AuthButton type="submit" primary disabled={signIn.isPending} className="flex-1">
              {signIn.isPending ? 'Creating workspace…' : 'Create workspace'}
            </AuthButton>
          </div>
        </form>
      </AuthLayout>
    )
  }

  return (
    <AuthLayout
      logoRef={logo}
      title="Sign in to Sprout"
      description={
        showPassword ? 'Enter your email and password to continue.' : 'Continue with your organisation’s sign-in.'
      }
      footer={
        config?.allowSignUp === false ? undefined : (
          <>
            New to Sprout?{' '}
            <Link to="/sign-up" className="font-medium text-foreground underline-offset-4 hover:underline">
              Create an account
            </Link>
          </>
        )
      }
    >
      <div className="flex flex-col gap-4">
        {search.error && (
          <p role="alert" className="rounded-lg border border-destructive/40 bg-destructive/10 p-3 text-sm">
            {SSO_ERRORS[search.error] ?? 'Sign-in did not complete. Try again.'}
          </p>
        )}
        <SsoButtons providers={providers} redirect={search.redirect} invite={inviteToken} divider={showPassword} />
        {showPassword ? (
          // noValidate: the form shows its own messages instead of the browser's pop-ups.
          <form onSubmit={submit} noValidate className="flex flex-col gap-4">
            <Field
              label="Email"
              type="email"
              autoComplete="email"
              autoFocus={providers.length === 0 || passwordRequested}
              value={email}
              onChange={(event) => setEmail(event.target.value)}
              error={submitted ? errors.email : undefined}
            />
            <Field
              label="Password"
              type="password"
              autoComplete="current-password"
              value={password}
              onChange={(event) => setPassword(event.target.value)}
              error={submitted ? errors.password : undefined}
            />
            {signInError}
            <AuthButton type="submit" primary={providers.length === 0} disabled={signIn.isPending}>
              {signIn.isPending ? 'Signing in…' : 'Sign in'}
            </AuthButton>
          </form>
        ) : (
          <button
            type="button"
            onClick={() => setPasswordRequested(true)}
            className="text-center text-xs text-muted-foreground underline-offset-4 hover:underline"
          >
            Administrator? Sign in with a password
          </button>
        )}
      </div>
    </AuthLayout>
  )
}
