import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Link, createFileRoute, redirect, useNavigate } from '@tanstack/react-router'
import { useRef, useState, type FormEvent } from 'react'
import { AuthButton, AuthLink } from '@/components/auth/auth-button'
import { AuthLayout } from '@/components/auth/auth-layout'
import styles from '@/components/auth/auth-layout.module.css'
import { SsoButtons } from '@/components/auth/sso-buttons'
import { Field } from '@/components/ui/field'
import { ApiError, api } from '@/lib/api/client'
import { authConfigQuery, inviteQuery, sessionQuery } from '@/lib/api/queries'
import { validateEmail } from '@/lib/validate-email'

const MIN_PASSWORD_LENGTH = 8

interface SignUpSearch {
  /** Token from an invite link: sign-up then joins that workspace and skips creating one. */
  invite?: string
}

export const Route = createFileRoute('/sign-up')({
  validateSearch: (search: Record<string, unknown>): SignUpSearch =>
    typeof search.invite === 'string' ? { invite: search.invite } : {},
  beforeLoad: async ({ context }) => {
    if (await context.queryClient.ensureQueryData(sessionQuery)) throw redirect({ to: '/inbox' })
  },
  component: SignUpPage,
})

/**
 * Two steps: the account, then the workspace it will own. Nothing is sent until the
 * second step. With an invite there is only the account step, and it joins the
 * invite's workspace.
 */
function SignUpPage() {
  const { invite: inviteToken } = Route.useSearch()
  const invite = useQuery({ ...inviteQuery(inviteToken ?? ''), enabled: inviteToken !== undefined })
  const invitedTo = invite.data?.workspace.name
  const config = useQuery(authConfigQuery).data
  const providers = config?.providers ?? []
  const navigate = useNavigate()
  const queryClient = useQueryClient()
  const [step, setStep] = useState<'account' | 'workspace'>('account')
  const logo = useRef<HTMLDivElement>(null)
  /** Where the logo sat on the first step, so the shorter second step keeps it there. */
  const [logoTop, setLogoTop] = useState<number>()
  const [name, setName] = useState('')
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [workspaceName, setWorkspaceName] = useState('')
  /** Field errors are only shown once the current step has been submitted. */
  const [submitted, setSubmitted] = useState(false)

  const errors = {
    name: name.trim() ? undefined : 'Enter your name.',
    email: validateEmail(email),
    password:
      password.length >= MIN_PASSWORD_LENGTH
        ? undefined
        : `Use at least ${MIN_PASSWORD_LENGTH} characters.`,
    workspaceName: workspaceName.trim() ? undefined : 'Enter a name for your workspace.',
  }

  const signUp = useMutation({
    mutationFn: api.signUp,
    onSuccess: (session) => {
      queryClient.setQueryData(sessionQuery.queryKey, session)
      void navigate({ to: '/inbox' })
    },
  })

  function submitAccount(event: FormEvent) {
    event.preventDefault()
    setSubmitted(true)
    if (errors.name || errors.email || errors.password) return
    if (inviteToken !== undefined) {
      signUp.mutate({ name: name.trim(), email: email.trim(), password, inviteToken })
      return
    }
    setSubmitted(false)
    if (logo.current) setLogoTop(logo.current.getBoundingClientRect().top + window.scrollY)
    setStep('workspace')
  }

  function submitWorkspace(event: FormEvent) {
    event.preventDefault()
    setSubmitted(true)
    if (errors.workspaceName) return
    signUp.mutate({
      name: name.trim(),
      email: email.trim(),
      password,
      workspaceName: workspaceName.trim(),
    })
  }

  const signUpError = signUp.isError && (
    <p role="alert" className="text-sm text-destructive">
      {/* 4xx answers explain themselves, e.g. the email is already registered or the invite expired. */}
      {signUp.error instanceof ApiError && signUp.error.status < 500
        ? signUp.error.message
        : 'Could not create your account. Check your connection and try again.'}
    </p>
  )

  const footer = (
    <>
      Already have an account?{' '}
      <Link
        to="/sign-in"
        // With an invite, signing in should lead back to it.
        search={inviteToken === undefined ? {} : { redirect: `/invite/${inviteToken}` }}
        className="font-medium text-foreground underline-offset-4 hover:underline">
        Sign in
      </Link>
    </>
  )

  if (config && !config.allowSignUp && inviteToken === undefined) {
    return (
      <AuthLayout
        title="Sign-ups are closed"
        description="New accounts here are by invitation. Ask someone for an invite link to their workspace."
        footer={footer}
      >
        <AuthLink to="/sign-in">Go to sign in</AuthLink>
      </AuthLayout>
    )
  }

  if (config && !config.allowPasswordSignIn) {
    return (
      <AuthLayout
        title={invitedTo ? `Join ${invitedTo}` : 'Create your account'}
        description="Accounts here are created by signing in with your organisation’s sign-in."
        footer={footer}
      >
        <SsoButtons providers={providers} invite={inviteToken} />
      </AuthLayout>
    )
  }

  if (step === 'account') {
    return (
      <AuthLayout
        title={invitedTo ? `Join ${invitedTo}` : 'Create your account'}
        description={
          inviteToken !== undefined
            ? 'Create your account to join the workspace.'
            : "Step 1 of 2. You'll set up your workspace next."
        }
        footer={footer}
        logoRef={logo}
      >
        <SsoButtons providers={providers} invite={inviteToken} divider />
        {/* noValidate: the form shows its own messages instead of the browser's pop-ups. */}
        {/* Keyed so each step mounts fresh inputs; otherwise React reuses them and autoFocus is skipped. */}
        <form key="account" onSubmit={submitAccount} noValidate className={`${styles.step} flex flex-col gap-4`}>
          <Field
            label="Name"
            autoComplete="name"
            autoFocus={providers.length === 0}
            value={name}
            onChange={(event) => setName(event.target.value)}
            error={submitted ? errors.name : undefined}
          />
          <Field
            label="Email"
            type="email"
            autoComplete="email"
            value={email}
            onChange={(event) => setEmail(event.target.value)}
            error={submitted ? errors.email : undefined}
          />
          <Field
            label="Password"
            type="password"
            autoComplete="new-password"
            value={password}
            onChange={(event) => setPassword(event.target.value)}
            error={submitted ? errors.password : undefined}
            hint={`At least ${MIN_PASSWORD_LENGTH} characters.`}
          />
          {signUpError}
          <AuthButton type="submit" primary disabled={signUp.isPending}>
            {inviteToken === undefined
              ? 'Continue'
              : signUp.isPending
                ? 'Creating account…'
                : 'Create account and join'}
          </AuthButton>
        </form>
      </AuthLayout>
    )
  }

  return (
    <AuthLayout
      title="Name your workspace"
      description="Step 2 of 2. It holds your teams and their work."
      footer={footer}
      logoTop={logoTop}
    >
      <form key="workspace" onSubmit={submitWorkspace} noValidate className={`${styles.step} flex flex-col gap-4`}>
        <Field
          label="Workspace name"
          autoComplete="organization"
          autoFocus
          placeholder="e.g. Acme"
          value={workspaceName}
          onChange={(event) => setWorkspaceName(event.target.value)}
          error={submitted ? errors.workspaceName : undefined}
          hint="Usually your company or project name. You can change it later."
        />
        {signUpError}
        <div className="flex gap-2">
          <AuthButton
            type="button"
            disabled={signUp.isPending}
            onClick={() => {
              setSubmitted(false)
              setStep('account')
            }}
          >
            Back
          </AuthButton>
          <AuthButton type="submit" primary disabled={signUp.isPending} className="flex-1">
            {signUp.isPending ? 'Creating workspace…' : 'Create workspace'}
          </AuthButton>
        </div>
      </form>
    </AuthLayout>
  )
}
