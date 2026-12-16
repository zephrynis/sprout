import { useMutation, useQueryClient } from '@tanstack/react-query'
import { Link, createFileRoute, redirect, useNavigate } from '@tanstack/react-router'
import { useState, type FormEvent } from 'react'
import { AuthLayout, Field, validateEmail } from '@/components/auth-layout'
import { Button } from '@/components/ui/button'
import { ApiError, api } from '@/lib/api/client'
import { sessionQuery } from '@/lib/api/queries'

const MIN_PASSWORD_LENGTH = 8

export const Route = createFileRoute('/sign-up')({
  beforeLoad: async ({ context }) => {
    if (await context.queryClient.ensureQueryData(sessionQuery)) throw redirect({ to: '/inbox' })
  },
  component: SignUpPage,
})

/** Two steps: the account, then the workspace it will own. Nothing is sent until the second step. */
function SignUpPage() {
  const navigate = useNavigate()
  const queryClient = useQueryClient()
  const [step, setStep] = useState<'account' | 'workspace'>('account')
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
    setSubmitted(false)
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

  const footer = (
    <>
      Already have an account?{' '}
      <Link to="/sign-in" className="font-medium text-foreground underline-offset-4 hover:underline">
        Sign in
      </Link>
    </>
  )

  if (step === 'account') {
    return (
      <AuthLayout
        title="Create your account"
        description="Step 1 of 2. You'll set up your workspace next."
        footer={footer}
      >
        {/* noValidate: the form shows its own messages instead of the browser's pop-ups. */}
        {/* Keyed so each step mounts fresh inputs; otherwise React reuses them and autoFocus is skipped. */}
        <form key="account" onSubmit={submitAccount} noValidate className="flex flex-col gap-4">
          <Field
            label="Name"
            autoComplete="name"
            autoFocus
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
          <Button type="submit" size="lg">
            Continue
          </Button>
        </form>
      </AuthLayout>
    )
  }

  return (
    <AuthLayout
      title="Name your workspace"
      description="Step 2 of 2. A workspace holds your teams, issues and projects."
      footer={footer}
    >
      <form key="workspace" onSubmit={submitWorkspace} noValidate className="flex flex-col gap-4">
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
        {signUp.isError && (
          <p role="alert" className="text-sm text-destructive">
            {/* 4xx answers explain themselves, e.g. the email is already registered. */}
            {signUp.error instanceof ApiError && signUp.error.status < 500
              ? signUp.error.message
              : 'Could not create your account. Check your connection and try again.'}
          </p>
        )}
        <div className="flex gap-2">
          <Button
            type="button"
            variant="outline"
            size="lg"
            disabled={signUp.isPending}
            onClick={() => {
              setSubmitted(false)
              setStep('account')
            }}
          >
            Back
          </Button>
          <Button type="submit" size="lg" disabled={signUp.isPending} className="flex-1">
            {signUp.isPending ? 'Creating workspace…' : 'Create workspace'}
          </Button>
        </div>
      </form>
    </AuthLayout>
  )
}
