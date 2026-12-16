import { useMutation, useQueryClient } from '@tanstack/react-query'
import { Link, createFileRoute, redirect, useRouter } from '@tanstack/react-router'
import { useState, type FormEvent } from 'react'
import { AuthLayout, Field, validateEmail } from '@/components/auth-layout'
import { Button } from '@/components/ui/button'
import { ApiError, api } from '@/lib/api/client'
import { sessionQuery } from '@/lib/api/queries'

interface SignInSearch {
  /** In-app address to return to after signing in. */
  redirect?: string
}

/** Only follow redirects that stay inside the app; anything else falls back to the inbox. */
function safeRedirect(target: string | undefined) {
  return target && target.startsWith('/') && !target.startsWith('//') ? target : '/inbox'
}

export const Route = createFileRoute('/sign-in')({
  validateSearch: (search: Record<string, unknown>): SignInSearch =>
    typeof search.redirect === 'string' ? { redirect: search.redirect } : {},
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
      description="Enter your email and password to continue."
      footer={
        <>
          New to Sprout?{' '}
          <Link to="/sign-up" className="font-medium text-foreground underline-offset-4 hover:underline">
            Create an account
          </Link>
        </>
      }
    >
      {/* noValidate: the form shows its own messages instead of the browser's pop-ups. */}
      <form onSubmit={submit} noValidate className="flex flex-col gap-4">
        <Field
          label="Email"
          type="email"
          autoComplete="email"
          autoFocus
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
            {signIn.error instanceof ApiError && signIn.error.status === 401
              ? signIn.error.message
              : 'Could not sign you in. Check your connection and try again.'}
          </p>
        )}
        <Button type="submit" size="lg" disabled={signIn.isPending}>
          {signIn.isPending ? 'Signing in…' : 'Sign in'}
        </Button>
      </form>
    </AuthLayout>
  )
}
