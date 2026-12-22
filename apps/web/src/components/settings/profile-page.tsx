import { useQuery } from '@tanstack/react-query'
import { useRef, useState, type FormEvent } from 'react'
import { ErrorState } from '@/components/ui/error-state'
import { Field } from '@/components/ui/field'
import { SkeletonBlock } from '@/components/ui/skeleton-block'
import { ApiError, type Profile as ProfileData } from '@/lib/api/client'
import { profileQuery, useSetAvatar, useUpdateAccount } from '@/lib/api/queries'
import { squareImage } from '@/lib/image'
import { useSession, type Session } from '@/lib/session'
import { validateEmail } from '@/lib/validate-email'
import { FormFooter, messageOf, wrongPassword } from './form-footer'
import { PersonAvatar } from './person-avatar'
import { SettingsButton } from './settings-button'
import { Section } from './settings-layout'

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

const USERNAME_PATTERN = /^[a-z0-9][a-z0-9._-]{2,29}$/

function Profile({ user }: { user: Session['user'] }) {
  const profile = useQuery(profileQuery)

  return (
    <Section title="Profile" description="How you appear to the people you work with.">
      {profile.isPending ? (
        <SkeletonBlock label="Loading your profile" className="h-64" />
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
      <PersonAvatar name={name} src={avatarUrl} large />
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
          <SettingsButton disabled={setAvatar.isPending} onClick={() => input.current?.click()}>
            {setAvatar.isPending ? 'Saving…' : avatarUrl ? 'Change picture' : 'Upload picture'}
          </SettingsButton>
          {avatarUrl && (
            <SettingsButton variant="ghost" disabled={setAvatar.isPending} onClick={() => setAvatar.mutate(null)}>
              Remove
            </SettingsButton>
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
