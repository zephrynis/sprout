import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Link, createFileRoute, redirect, useRouter } from '@tanstack/react-router'
import { useState, type FormEvent } from 'react'
import { AuthButton } from '@/components/auth/auth-button'
import { AuthLayout } from '@/components/auth/auth-layout'
import { SsoButtons } from '@/components/auth/sso-buttons'
import { Field } from '@/components/ui/field'
import { ApiError, api } from '@/lib/api/client'
import { authConfigQuery, sessionQuery } from '@/lib/api/queries'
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

function SignInPage() {
  const search = Route.useSearch()
  const router = useRouter()
  const queryClient = useQueryClient()
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  /** Field errors are only shown once the form has been submitted. */
  const [submitted, setSubmitted] = useState(false)
  const config = useQuery(authConfigQuery).data
  const providers = config?.providers ?? []
  /** With passwords turned off, administrators can still ask for the form. */
  const [passwordRequested, setPasswordRequested] = useState(false)
  // Until the settings load (or if they cannot), offer the password form as before.
  const showPassword = (config?.allowPasswordSignIn ?? true) || passwordRequested

  const errors = {
    email: validateEmail(email),
    password: password ? undefined : 'Enter your password.',
  }

  const signIn = useMutation({
    mutationFn: api.signIn,
    onSuccess: (session) => {
      queryClient.setQueryData(sessionQuery.queryKey, session)
      router.history.push(safeRedirect(search.redirect))
    },
  })

  function submit(event: FormEvent) {
    event.preventDefault()
    setSubmitted(true)
    if (errors.email || errors.password) return
    signIn.mutate({ email: email.trim(), password })
  }

  return (
    <AuthLayout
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
        <SsoButtons providers={providers} redirect={search.redirect} divider={showPassword} />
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
            {signIn.isError && (
              <p role="alert" className="text-sm text-destructive">
                {signIn.error instanceof ApiError && (signIn.error.status === 401 || signIn.error.status === 403)
                  ? signIn.error.message
                  : 'Could not sign you in. Check your connection and try again.'}
              </p>
            )}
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
