import { IconDeviceDesktopFilled, IconDeviceMobileFilled, IconKeyFilled } from '@tabler/icons-react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useRef, useState, type FormEvent } from 'react'
import { Field, validateEmail } from '@/components/auth-layout'
import { CopyField } from '@/components/copy-field'
import { PersonAvatar } from '@/components/inbox/detail-parts'
import { Section, row } from '@/components/settings/settings-layout'
import { ErrorState } from '@/components/arc-app/arc-error-state'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Skeleton } from '@/components/ui/skeleton'
import { ApiError, type CreatedApiToken, type Profile as ProfileData } from '@/lib/api/client'
import {
  connectedAppsQuery,
  profileQuery,
  sessionQuery,
  sessionsQuery,
  tokensQuery,
  useChangePassword,
  useCreateToken,
  useDisconnectApp,
  useEndSession,
  useRevokeToken,
  useSetAvatar,
  useSignOutOthers,
  useUpdateAccount,
} from '@/lib/api/queries'
import { squareImage } from '@/lib/image'
import { useSession, type Session } from '@/lib/session'
import { describeDevice } from '@/lib/user-agent'

/** Who you are: your name and the email you sign in with. */
export function ProfilePage() {
  const session = useSession()
  if (!session) return null
  return (
    <>
      <Profile user={session.user} />
      <Email user={session.user} hasPassword={session.hasPassword} />
    </>
  )
}

/** How you sign in, and what else can act as you: other sessions, connected apps and API tokens. */
export function SecurityPage() {
  const session = useSession()
  if (!session) return null
  return (
    <>
      <Password hasPassword={session.hasPassword} />
      <Sessions />
      <ConnectedApps />
      <ApiTokens workspace={session.workspace.name} />
    </>
  )
}

/** The row under a form: its button, then what happened when it was last pressed. */
function FormFooter({
  label,
  pendingLabel,
  pending,
  disabled,
  error,
  success,
}: {
  label: string
  pendingLabel: string
  pending: boolean
  disabled?: boolean
  error?: string
  success?: string
}) {
  return (
    <div className="flex items-center gap-3">
      <Button data-arc-primary type="submit" size="sm" disabled={pending || disabled}>
        {pending ? pendingLabel : label}
      </Button>
      {error ? (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      ) : (
        success && (
          <p role="status" className="text-sm text-muted-foreground">
            {success}
          </p>
        )
      )}
    </div>
  )
}

/** The server's message when it is one meant for the user, otherwise a generic one. */
const messageOf = (error: unknown, fallback: string) =>
  error instanceof ApiError && error.status < 500 && error.status !== 401 ? error.message : fallback

const wrongPassword = (error: unknown) => error instanceof ApiError && error.code === 'wrong_password'

const USERNAME_PATTERN = /^[a-z0-9][a-z0-9._-]{2,29}$/

function Profile({ user }: { user: Session['user'] }) {
  const profile = useQuery(profileQuery)

  return (
    <Section title="Profile" description="How you appear to the people you work with.">
      {profile.isPending ? (
        <Skeleton aria-busy="true" aria-label="Loading your profile" className="h-64" />
      ) : profile.isError ? (
        <ErrorState title="Your profile could not be loaded" onRetry={() => profile.refetch()} />
      ) : (
        <div className="flex flex-col gap-6">
          <ProfilePicture name={user.name} avatarUrl={profile.data.avatarUrl} />
          <ProfileForm profile={profile.data} />
        </div>
      )}
    </Section>
  )
}

function ProfilePicture({ name, avatarUrl }: { name: string; avatarUrl: string | null }) {
  const setAvatar = useSetAvatar()
  const input = useRef<HTMLInputElement>(null)
  /** Set when the chosen file could not be read as an image. */
  const [unreadable, setUnreadable] = useState(false)

  async function choose(file: File | undefined) {
    if (!file) return
    setUnreadable(false)
    setAvatar.reset()
    try {
      setAvatar.mutate(await squareImage(file))
    } catch {
      setUnreadable(true)
    }
  }

  return (
    <div className="flex items-center gap-4">
      <PersonAvatar name={name} src={avatarUrl} className="size-16 [&_[data-slot=avatar-fallback]]:text-lg" />
      <div className="flex flex-col gap-2">
        <p className="text-sm font-medium">Profile picture</p>
        <div className="flex items-center gap-2">
          <input
            ref={input}
            type="file"
            accept="image/png,image/jpeg,image/webp,image/gif"
            className="sr-only"
            aria-label="Choose a profile picture"
            tabIndex={-1}
            onChange={(event) => {
              void choose(event.target.files?.[0])
              // So choosing the same file again still counts as a change.
              event.target.value = ''
            }}
          />
          <Button variant="outline" size="sm" disabled={setAvatar.isPending} onClick={() => input.current?.click()}>
            {setAvatar.isPending ? 'Saving…' : avatarUrl ? 'Change picture' : 'Upload picture'}
          </Button>
          {avatarUrl && (
            <Button variant="ghost" size="sm" disabled={setAvatar.isPending} onClick={() => setAvatar.mutate(null)}>
              Remove
            </Button>
          )}
        </div>
        {unreadable || setAvatar.isError ? (
          <p role="alert" className="text-sm text-destructive">
            {unreadable
              ? 'That file could not be read as an image. Try a PNG or JPEG.'
              : messageOf(setAvatar.error, 'Your picture could not be saved. Try again.')}
          </p>
        ) : (
          <p className="text-xs text-muted-foreground">It is cropped to a square. Without one, your initials are shown.</p>
        )}
      </div>
    </div>
  )
}

function ProfileForm({ profile }: { profile: ProfileData }) {
  const update = useUpdateAccount()
  const [name, setName] = useState(profile.name)
  const [username, setUsername] = useState(profile.username ?? '')
  const [jobTitle, setJobTitle] = useState(profile.jobTitle ?? '')
  const [submitted, setSubmitted] = useState(false)

  const next = { name: name.trim(), username: username.trim().toLowerCase() || null, jobTitle: jobTitle.trim() || null }
  const changed =
    next.name !== profile.name || next.username !== profile.username || next.jobTitle !== profile.jobTitle
  const errors = {
    name: next.name ? undefined : 'Enter your name.',
    username:
      next.username === null || USERNAME_PATTERN.test(next.username)
        ? undefined
        : 'Use 3 to 30 letters, digits, dots, dashes or underscores, starting with a letter or digit.',
  }
  const usernameTaken = update.isError && update.error instanceof ApiError && update.error.code === 'username_taken'

  const edit = (set: (value: string) => void) => (event: { target: { value: string } }) => {
    set(event.target.value)
    update.reset()
  }

  function submit(event: FormEvent) {
    event.preventDefault()
    setSubmitted(true)
    if (!changed || errors.name || errors.username) return
    update.mutate(next, { onSuccess: () => setSubmitted(false) })
  }

  return (
    <form onSubmit={submit} noValidate className="flex flex-col gap-4">
      <Field
        label="Full name"
        value={name}
        onChange={edit(setName)}
        maxLength={100}
        autoComplete="name"
        error={submitted ? errors.name : undefined}
      />
      <Field
        label="Username"
        value={username}
        onChange={edit(setUsername)}
        maxLength={30}
        autoComplete="username"
        autoCapitalize="none"
        spellCheck={false}
        placeholder="e.g. sam.smith"
        hint="A short handle that is yours alone. Optional."
        error={usernameTaken ? update.error.message : submitted ? errors.username : undefined}
      />
      <Field
        label="Job title"
        value={jobTitle}
        onChange={edit(setJobTitle)}
        maxLength={100}
        autoComplete="organization-title"
        placeholder="e.g. Product designer"
        hint="Shown next to your name in member lists. Optional."
      />
      <FormFooter
        label="Save changes"
        pendingLabel="Saving…"
        pending={update.isPending}
        disabled={!changed}
        error={
          update.isError && !usernameTaken
            ? messageOf(update.error, 'Your profile could not be saved. Try again.')
            : undefined
        }
        success={update.isSuccess ? 'Saved.' : undefined}
      />
    </form>
  )
}

function Email({ user, hasPassword }: { user: Session['user']; hasPassword: boolean }) {
  const update = useUpdateAccount()
  const [email, setEmail] = useState(user.email)
  const [password, setPassword] = useState('')
  const [submitted, setSubmitted] = useState(false)
  const changed = email.trim().toLowerCase() !== user.email
  const errors = {
    email: validateEmail(email),
    password: password ? undefined : 'Enter your current password.',
  }

  function submit(event: FormEvent) {
    event.preventDefault()
    setSubmitted(true)
    if (!changed || errors.email || errors.password) return
    update.mutate(
      { email: email.trim(), currentPassword: password },
      {
        onSuccess: (session) => {
          setEmail(session.user.email)
          setPassword('')
          setSubmitted(false)
        },
      },
    )
  }

  const passwordError = update.isError && wrongPassword(update.error)
  const emailTaken = update.isError && update.error instanceof ApiError && update.error.code === 'email_taken'

  if (!hasPassword) {
    return (
      <Section
        title="Email"
        description={`${user.email}. You sign in through single sign-on, so your email cannot be changed here until you set a password under Security & access.`}
      >
        {null}
      </Section>
    )
  }

  return (
    <Section title="Email" description="The address you sign in with.">
      <form onSubmit={submit} noValidate className="flex flex-col gap-4">
        <Field
          label="Email"
          type="email"
          value={email}
          onChange={(event) => {
            setEmail(event.target.value)
            update.reset()
          }}
          autoComplete="email"
          error={emailTaken ? update.error.message : submitted ? errors.email : undefined}
        />
        {changed && (
          <Field
            label="Current password"
            type="password"
            value={password}
            onChange={(event) => {
              setPassword(event.target.value)
              update.reset()
            }}
            autoComplete="current-password"
            hint="Needed to confirm it is you."
            error={passwordError ? update.error.message : submitted ? errors.password : undefined}
          />
        )}
        <FormFooter
          label="Change email"
          pendingLabel="Saving…"
          pending={update.isPending}
          disabled={!changed}
          error={
            update.isError && !passwordError && !emailTaken
              ? messageOf(update.error, 'Your email could not be changed. Try again.')
              : undefined
          }
          success={update.isSuccess ? 'Email changed.' : undefined}
        />
      </form>
    </Section>
  )
}

function Password({ hasPassword }: { hasPassword: boolean }) {
  const change = useChangePassword()
  const queryClient = useQueryClient()
  const [current, setCurrent] = useState('')
  const [next, setNext] = useState('')
  const [confirm, setConfirm] = useState('')
  const [submitted, setSubmitted] = useState(false)
  const errors = {
    current: current || !hasPassword ? undefined : 'Enter your current password.',
    next: next.length >= 8 ? undefined : 'Use at least 8 characters.',
    confirm: confirm === next ? undefined : 'The passwords do not match.',
  }

  function submit(event: FormEvent) {
    event.preventDefault()
    setSubmitted(true)
    if (errors.current || errors.next || errors.confirm) return
    change.mutate(
      { ...(hasPassword ? { currentPassword: current } : {}), newPassword: next },
      {
        onSuccess: () => {
          // The account has a password now, which changes what this page offers.
          void queryClient.invalidateQueries({ queryKey: sessionQuery.queryKey })
          setCurrent('')
          setNext('')
          setConfirm('')
          setSubmitted(false)
        },
      },
    )
  }

  const edit = (set: (value: string) => void) => (event: { target: { value: string } }) => {
    set(event.target.value)
    change.reset()
  }
  const currentWrong = change.isError && wrongPassword(change.error)

  return (
    <Section
      title="Password"
      description={
        hasPassword
          ? 'Changing your password signs you out everywhere except this browser.'
          : 'You sign in through single sign-on and have no password. Setting one lets you sign in with your email too, if password sign-in is allowed.'
      }
    >
      <form onSubmit={submit} noValidate className="flex flex-col gap-4">
        {hasPassword && (
          <Field
            label="Current password"
            type="password"
            value={current}
            onChange={edit(setCurrent)}
            autoComplete="current-password"
            error={currentWrong ? change.error.message : submitted ? errors.current : undefined}
          />
        )}
        <Field
          label="New password"
          type="password"
          value={next}
          onChange={edit(setNext)}
          autoComplete="new-password"
          hint="At least 8 characters."
          error={submitted ? errors.next : undefined}
        />
        <Field
          label="Confirm new password"
          type="password"
          value={confirm}
          onChange={edit(setConfirm)}
          autoComplete="new-password"
          error={submitted ? errors.confirm : undefined}
        />
        <FormFooter
          label={hasPassword ? 'Change password' : 'Set password'}
          pendingLabel="Saving…"
          pending={change.isPending}
          error={
            change.isError && !currentWrong
              ? messageOf(change.error, 'Your password could not be changed. Try again.')
              : undefined
          }
          success={change.isSuccess ? 'Password saved.' : undefined}
        />
      </form>
    </Section>
  )
}

const usedFormat = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric', year: 'numeric' })

const MINUTE = 60_000

/** "just now", "5 minutes ago", "3 hours ago", then a date. */
function ago(iso: string) {
  const elapsed = Date.now() - new Date(iso).getTime()
  const plural = (count: number, unit: string) => `${count} ${unit}${count === 1 ? '' : 's'} ago`
  if (elapsed < 2 * MINUTE) return 'just now'
  if (elapsed < 60 * MINUTE) return plural(Math.floor(elapsed / MINUTE), 'minute')
  if (elapsed < 24 * 60 * MINUTE) return plural(Math.floor(elapsed / (60 * MINUTE)), 'hour')
  if (elapsed < 7 * 24 * 60 * MINUTE) return plural(Math.floor(elapsed / (24 * 60 * MINUTE)), 'day')
  return `on ${usedFormat.format(new Date(iso))}`
}

function Sessions() {
  const sessions = useQuery(sessionsQuery)
  const endSession = useEndSession()
  const signOutOthers = useSignOutOthers()
  const others = sessions.data?.filter((session) => !session.current).length ?? 0

  return (
    <Section
      title="Sessions"
      description="The browsers and devices where you are signed in. Sign out any you do not recognise, then change your password. Connected apps and API tokens are listed separately below."
      action={
        others > 0 && (
          <Button
            variant="outline"
            size="sm"
            disabled={signOutOthers.isPending}
            onClick={() => signOutOthers.mutate()}
          >
            {signOutOthers.isPending ? 'Signing out…' : 'Sign out everywhere else'}
          </Button>
        )
      }
    >
      {sessions.isPending ? (
        <Skeleton aria-busy="true" aria-label="Loading sessions" className="h-14" />
      ) : sessions.isError ? (
        <ErrorState title="Sessions could not be loaded" onRetry={() => sessions.refetch()} />
      ) : (
        <ul className="rounded-lg border">
          {sessions.data.map((session) => {
            const device = describeDevice(session.userAgent)
            const DeviceIcon = device.kind === 'mobile' ? IconDeviceMobileFilled : IconDeviceDesktopFilled
            return (
              <li key={session.id} className={row}>
                <DeviceIcon aria-hidden="true" className="size-5 shrink-0 text-muted-foreground" />
                <div className="min-w-0 flex-1">
                  <p className="truncate" title={session.userAgent ?? undefined}>
                    {device.name}
                    {session.current && (
                      <span className="ml-2 rounded-full bg-primary/15 px-1.5 py-0.5 text-xs font-medium text-primary">
                        This device
                      </span>
                    )}
                  </p>
                  {/* Two lines on phones; elsewhere each fact stays whole, so a tight row wraps between facts. */}
                  <p className="text-xs text-muted-foreground">
                    <span className="inline-block max-sm:block">
                      {session.current
                        ? 'Active now'
                        : session.lastActiveAt
                          ? `Last active ${ago(session.lastActiveAt)}`
                          : 'Last activity unknown'}
                      <span className="max-sm:hidden"> ·</span>
                    </span>{' '}
                    <span className="inline-block">
                      signed in {ago(session.createdAt)}
                      {session.ipAddress && ' ·'}
                    </span>{' '}
                    {session.ipAddress && <span className="inline-block">{session.ipAddress}</span>}
                  </p>
                </div>
                {!session.current && (
                  <Button
                    variant="outline"
                    size="xs"
                    disabled={endSession.isPending}
                    onClick={() => endSession.mutate(session.id)}
                  >
                    Sign out
                  </Button>
                )}
              </li>
            )
          })}
        </ul>
      )}
      {(endSession.isError || signOutOthers.isError) && (
        <p role="alert" className="text-sm text-destructive">
          That did not work. Try again.
        </p>
      )}
    </Section>
  )
}

function ConnectedApps() {
  const apps = useQuery(connectedAppsQuery)
  const disconnect = useDisconnectApp()
  const mcpUrl = `${window.location.origin}/api/mcp`

  return (
    <Section
      title="Connected apps"
      description="AI assistants and other apps you have connected to Sprout through its MCP server. Each acts as you in one workspace."
    >
      <div className="flex flex-col gap-2">
        <p className="text-sm text-muted-foreground">
          To connect one, add this address as an MCP server in the app. It will open Sprout in
          your browser and ask you to approve.
        </p>
        <CopyField label="MCP server address" value={mcpUrl} />
      </div>

      {apps.isPending ? (
        <Skeleton aria-busy="true" aria-label="Loading connected apps" className="h-12" />
      ) : apps.isError ? (
        <ErrorState title="Connected apps could not be loaded" onRetry={() => apps.refetch()} />
      ) : apps.data.length === 0 ? (
        <p className="rounded-lg border border-dashed p-4 text-center text-sm text-muted-foreground">
          No apps are connected.
        </p>
      ) : (
        <ul className="rounded-lg border">
          {apps.data.map((app) => (
            <li key={app.id} className={row}>
              <div className="min-w-0 flex-1">
                <p className="truncate">
                  {app.app} <span className="text-muted-foreground">in {app.workspace}</span>
                </p>
                <p className="text-xs text-muted-foreground">
                  Connected {usedFormat.format(new Date(app.createdAt))} ·{' '}
                  {app.lastUsedAt ? `last used ${usedFormat.format(new Date(app.lastUsedAt))}` : 'never used'}
                </p>
              </div>
              <Button
                variant="outline"
                size="xs"
                disabled={disconnect.isPending}
                onClick={() => disconnect.mutate(app.id)}
              >
                Disconnect
              </Button>
            </li>
          ))}
        </ul>
      )}
      {disconnect.isError && (
        <p role="alert" className="text-sm text-destructive">
          That app could not be disconnected. Try again.
        </p>
      )}
    </Section>
  )
}

function ApiTokens({ workspace }: { workspace: string }) {
  const tokens = useQuery(tokensQuery)
  const createToken = useCreateToken()
  const revokeToken = useRevokeToken()
  const [name, setName] = useState('')
  /** The token just created: the only time its secret can be shown. */
  const [created, setCreated] = useState<CreatedApiToken | null>(null)
  function submit(event: FormEvent) {
    event.preventDefault()
    if (!name.trim() || createToken.isPending) return
    createToken.mutate(name.trim(), {
      onSuccess: (token) => {
        setCreated(token)
        setName('')
      },
    })
  }

  return (
    <Section
      title="API tokens"
      description={`For scripts, and for apps that cannot sign in through the browser. A token acts as you in the ${workspace} workspace, the one you have open, so treat it like a password. Send it as "Authorization: Bearer <token>".`}
    >
      <form onSubmit={submit} className="flex items-center gap-2">
        <Input
          value={name}
          onChange={(event) => setName(event.target.value)}
          maxLength={60}
          placeholder="Token name, e.g. Backup script"
          aria-label="Token name"
          className="h-8 flex-1"
        />
        <Button data-arc-primary type="submit" size="sm" disabled={!name.trim() || createToken.isPending}>
          <IconKeyFilled />
          {createToken.isPending ? 'Creating…' : 'Create token'}
        </Button>
      </form>
      {createToken.isError && (
        <p role="alert" className="text-sm text-destructive">
          {createToken.error.message || 'The token could not be created. Try again.'}
        </p>
      )}
      {created && (
        <div className="flex flex-col gap-2 rounded-lg border bg-muted/30 p-3">
          <p className="text-sm">
            Copy the token for “{created.name}” now.{' '}
            <strong className="font-medium">It will not be shown again.</strong>
          </p>
          <CopyField label="New API token" value={created.token} />
        </div>
      )}

      {tokens.isPending ? (
        <Skeleton aria-busy="true" aria-label="Loading API tokens" className="h-12" />
      ) : tokens.isError ? (
        <ErrorState title="API tokens could not be loaded" onRetry={() => tokens.refetch()} />
      ) : tokens.data.length === 0 ? (
        <p className="rounded-lg border border-dashed p-4 text-center text-sm text-muted-foreground">
          You have no API tokens for this workspace.
        </p>
      ) : (
        <ul className="rounded-lg border">
          {tokens.data.map((token) => (
            <li key={token.id} className={row}>
              <div className="min-w-0 flex-1">
                <p className="truncate">{token.name}</p>
                <p className="text-xs text-muted-foreground">
                  Created {usedFormat.format(new Date(token.createdAt))} ·{' '}
                  {token.lastUsedAt
                    ? `last used ${usedFormat.format(new Date(token.lastUsedAt))}`
                    : 'never used'}
                </p>
              </div>
              <Button
                variant="outline"
                size="xs"
                disabled={revokeToken.isPending}
                onClick={() => {
                  revokeToken.mutate(token.id)
                  if (token.id === created?.id) setCreated(null)
                }}
              >
                Revoke
              </Button>
            </li>
          ))}
        </ul>
      )}
      {revokeToken.isError && (
        <p role="alert" className="text-sm text-destructive">
          That token could not be revoked. Try again.
        </p>
      )}
    </Section>
  )
}
