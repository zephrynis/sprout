import { IconDeviceDesktopFilled, IconDeviceMobileFilled, IconKeyFilled } from '@tabler/icons-react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useState, type FormEvent } from 'react'
import { Checkbox } from '@/components/ui/checkbox/checkbox'
import { ErrorState } from '@/components/ui/error-state'
import { Field } from '@/components/ui/field'
import { SkeletonBlock } from '@/components/ui/skeleton-block'
import { type CreatedApiToken, messageOf } from '@/lib/api/client'
import {
  connectedAppsQuery,
  sessionQuery,
  sessionsQuery,
  tokensQuery,
  useAllowAppRuns,
  useChangePassword,
  useCreateToken,
  useDisconnectApp,
  useEndSession,
  useRevokeToken,
  useSignOutOthers,
} from '@/lib/api/queries'
import { ago, fullDate } from '@/lib/dates'
import { useSession } from '@/lib/session'
import { describeDevice } from '@/lib/user-agent'
import { CopyField } from './copy-field'
import { FormFooter, wrongPassword } from './form-footer'
import { SettingsButton } from './settings-button'
import { Section, row } from './settings-layout'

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
          disabled={!current && !next && !confirm}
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
          <SettingsButton
            disabled={signOutOthers.isPending}
            onClick={() => signOutOthers.mutate()}
          >
            {signOutOthers.isPending ? 'Signing out…' : 'Sign out everywhere else'}
          </SettingsButton>
        )
      }
    >
      {sessions.isPending ? (
        <SkeletonBlock label="Loading sessions" className="h-14" />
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
                  <SettingsButton compact disabled={endSession.isPending} onClick={() => endSession.mutate(session.id)}>
                    Sign out
                  </SettingsButton>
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
  const allowRuns = useAllowAppRuns()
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
        <SkeletonBlock label="Loading connected apps" className="h-12" />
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
                  Connected {fullDate(app.createdAt)} ·{' '}
                  {app.lastUsedAt ? `last used ${fullDate(app.lastUsedAt)}` : 'never used'}
                </p>
                <div className="mt-2">
                  <Checkbox
                    label="May start agents"
                    description="Without asking you each time. Agents use up your Claude allowance, and can push code, open draft pull requests and post reviews with your code host account."
                    checked={allowRuns.isPending && allowRuns.variables.id === app.id ? allowRuns.variables.mayStartRuns : app.mayStartRuns}
                    disabled={allowRuns.isPending}
                    onCheckedChange={(checked) => allowRuns.mutate({ id: app.id, mayStartRuns: checked === true })}
                  />
                </div>
              </div>
              <SettingsButton compact disabled={disconnect.isPending} onClick={() => disconnect.mutate(app.id)}>
                Disconnect
              </SettingsButton>
            </li>
          ))}
        </ul>
      )}
      {allowRuns.isError && (
        <p role="alert" className="text-sm text-destructive">
          Whether that app may start agents could not be changed. Try again.
        </p>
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
        <div className="min-w-0 flex-1">
          <Field
            label="Token name"
            hideLabel
            value={name}
            onChange={(event) => setName(event.target.value)}
            maxLength={60}
            placeholder="Token name, e.g. Backup script"
          />
        </div>
        <SettingsButton data-primary type="submit" disabled={!name.trim() || createToken.isPending}>
          <IconKeyFilled />
          {createToken.isPending ? 'Creating…' : 'Create token'}
        </SettingsButton>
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
        <SkeletonBlock label="Loading API tokens" className="h-12" />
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
                  Created {fullDate(token.createdAt)} ·{' '}
                  {token.lastUsedAt
                    ? `last used ${fullDate(token.lastUsedAt)}`
                    : 'never used'}
                </p>
              </div>
              <SettingsButton
                compact
                disabled={revokeToken.isPending}
                onClick={() => {
                  revokeToken.mutate(token.id)
                  if (token.id === created?.id) setCreated(null)
                }}
              >
                Revoke
              </SettingsButton>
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
