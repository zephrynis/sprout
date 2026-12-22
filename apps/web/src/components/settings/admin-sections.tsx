import { IconPlus } from '@tabler/icons-react'
import { useQuery } from '@tanstack/react-query'
import { useId, useState, type FormEvent } from 'react'
import { CopyField } from '@/components/copy-field'
import { PersonAvatar } from '@/components/inbox/detail-parts'
import { Section, row } from '@/components/settings/settings-layout'
import { ErrorState } from '@/components/arc-app/arc-error-state'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { Dialog, DialogContent } from '@/components/arc-v2/dialog/dialog'
import { Input } from '@/components/arc-v2/input/input'
import styles from '@/components/arc-app/arc-new-issue-dialog.module.css'
import { Button as ArcButton } from '@/components/arc-v2/button/button'
import { Skeleton } from '@/components/ui/skeleton'
import { ApiError, type InstanceSettings, type OidcProvider } from '@/lib/api/client'
import {
  providersQuery,
  settingsQuery,
  usersQuery,
  useDeleteProvider,
  useSaveProvider,
  useSetAdmin,
  useTestProvider,
  useUpdateSettings,
} from '@/lib/api/queries'
import { useSession } from '@/lib/session'

/** The server's message when it is one meant for the user, otherwise a generic one. */
const messageOf = (error: unknown, fallback: string) =>
  error instanceof ApiError && error.status === 400 ? error.message : fallback

/** A checkbox with a label and a line of explanation, laid out as a row. */
function Toggle({
  label,
  description,
  checked,
  disabled,
  onChange,
}: {
  label: string
  description: string
  checked: boolean
  disabled?: boolean
  onChange: (checked: boolean) => void
}) {
  const id = useId()
  return (
    <div className="flex items-start gap-3">
      <Checkbox
        id={id}
        checked={checked}
        disabled={disabled}
        onCheckedChange={(value) => onChange(value === true)}
        aria-describedby={`${id}-description`}
        className="mt-0.5"
      />
      <div className="flex flex-col gap-0.5">
        <label htmlFor={id} className="text-sm font-medium">
          {label}
        </label>
        <p id={`${id}-description`} className="text-sm text-muted-foreground">
          {description}
        </p>
      </div>
    </div>
  )
}

// ---------------------------------------------------------------------------
// Sign-in and sign-up

export function SignInSettings() {
  const settings = useQuery(settingsQuery)
  const update = useUpdateSettings()
  const change = (changes: Partial<InstanceSettings>) => update.mutate(changes)

  return (
    <Section title="Sign-in and sign-up" description="Who can create an account, and how people sign in.">
      {settings.isPending ? (
        <Skeleton aria-busy="true" aria-label="Loading settings" className="h-24" />
      ) : settings.isError ? (
        <ErrorState title="Settings could not be loaded" onRetry={() => settings.refetch()} />
      ) : (
        <div className="flex flex-col gap-4 rounded-lg border p-4">
          <Toggle
            label="Allow anyone to sign up"
            description="When off, new people can only join through an invite link to a workspace."
            checked={settings.data.allowSignUp}
            disabled={update.isPending}
            onChange={(allowSignUp) => change({ allowSignUp })}
          />
          <Toggle
            label="Allow signing in with a password"
            description="When off, people must use single sign-on. Administrators can still use their password, so a broken provider cannot lock everyone out."
            checked={settings.data.allowPasswordSignIn}
            disabled={update.isPending}
            onChange={(allowPasswordSignIn) => change({ allowPasswordSignIn })}
          />
          {update.isError && (
            <p role="alert" className="text-sm text-destructive">
              {messageOf(update.error, 'That setting could not be saved. Try again.')}
            </p>
          )}
        </div>
      )}
    </Section>
  )
}

// ---------------------------------------------------------------------------
// Single sign-on providers

export function Providers() {
  const providers = useQuery(providersQuery)
  const remove = useDeleteProvider()
  const test = useTestProvider()
  /** The provider being edited, 'new' for the add dialog, or null when closed. */
  const [editing, setEditing] = useState<OidcProvider | 'new' | null>(null)
  /** The provider whose Remove button was pressed once and is waiting for confirmation. */
  const [confirming, setConfirming] = useState<string | null>(null)

  return (
    <Section
      title="Single sign-on"
      description="Let people sign in through an identity provider that supports OpenID Connect, such as Keycloak, Authentik, Okta, Microsoft Entra ID or Google."
      action={
        <Button data-arc-primary size="sm" onClick={() => setEditing('new')}>
          <IconPlus />
          Add provider
        </Button>
      }
    >
      {providers.isPending ? (
        <Skeleton aria-busy="true" aria-label="Loading providers" className="h-12" />
      ) : providers.isError ? (
        <ErrorState title="Providers could not be loaded" onRetry={() => providers.refetch()} />
      ) : providers.data.length === 0 ? (
        <p className="rounded-lg border border-dashed p-4 text-center text-sm text-muted-foreground">
          No providers yet. People sign in with an email and password.
        </p>
      ) : (
        <ul className="rounded-lg border">
          {providers.data.map((provider) => (
            <li key={provider.id} className={row}>
              <div className="min-w-0 flex-1">
                <p className="truncate font-medium">
                  {provider.name}
                  {!provider.enabled && <span className="font-normal text-muted-foreground"> (off)</span>}
                </p>
                <p className="truncate text-xs text-muted-foreground">{provider.issuer}</p>
              </div>
              {confirming === provider.id ? (
                <>
                  <Button
                    variant="destructive"
                    size="xs"
                    disabled={remove.isPending}
                    onClick={() => remove.mutate(provider.id, { onSettled: () => setConfirming(null) })}
                  >
                    Confirm remove
                  </Button>
                  <Button variant="ghost" size="xs" onClick={() => setConfirming(null)}>
                    Cancel
                  </Button>
                </>
              ) : (
                <>
                  <Button
                    variant="outline"
                    size="xs"
                    disabled={test.isPending}
                    onClick={() => test.mutate(provider.id)}
                  >
                    {test.isPending && test.variables === provider.id ? 'Testing…' : 'Test'}
                  </Button>
                  <Button variant="outline" size="xs" onClick={() => setEditing(provider)}>
                    Edit
                  </Button>
                  <Button
                    variant="outline"
                    size="xs"
                    onClick={() => {
                      remove.reset()
                      setConfirming(provider.id)
                    }}
                  >
                    Remove
                  </Button>
                </>
              )}
            </li>
          ))}
        </ul>
      )}
      {test.data && (
        <p role="status" className={test.data.ok ? 'text-sm text-muted-foreground' : 'text-sm text-destructive'}>
          {test.data.ok ? `The provider is reachable. ${test.data.message}` : test.data.message}
        </p>
      )}
      {test.isError && (
        <p role="alert" className="text-sm text-destructive">
          The test could not be run. Try again.
        </p>
      )}
      {remove.isError && (
        <p role="alert" className="text-sm text-destructive">
          {messageOf(remove.error, 'That provider could not be removed. Try again.')}
        </p>
      )}
      {editing && (
        <ProviderDialog
          // Keyed so the form starts fresh for each provider.
          key={editing === 'new' ? 'new' : editing.id}
          provider={editing === 'new' ? null : editing}
          onClose={() => setEditing(null)}
        />
      )}
    </Section>
  )
}

function ProviderDialog({ provider, onClose }: { provider: OidcProvider | null; onClose: () => void }) {
  const save = useSaveProvider()
  const [name, setName] = useState(provider?.name ?? '')
  const [issuer, setIssuer] = useState(provider?.issuer ?? '')
  const [clientId, setClientId] = useState(provider?.clientId ?? '')
  const [clientSecret, setClientSecret] = useState('')
  const [scopes, setScopes] = useState(provider?.scopes ?? 'openid email profile')
  const [enabled, setEnabled] = useState(provider?.enabled ?? true)
  const [createAccounts, setCreateAccounts] = useState(provider?.createAccounts ?? true)
  const [submitted, setSubmitted] = useState(false)
  /** Set after creating, to show the address the provider needs before the dialog closes. */
  const [created, setCreated] = useState<OidcProvider | null>(null)

  const errors = {
    name: name.trim() ? undefined : 'Enter a name.',
    issuer: /^https?:\/\/\S+$/.test(issuer.trim()) ? undefined : 'Enter the issuer address, starting with https://.',
    clientId: clientId.trim() ? undefined : 'Enter the client ID.',
    // When editing, an empty secret means "keep the one already stored".
    clientSecret: clientSecret || provider ? undefined : 'Enter the client secret.',
    scopes: scopes.split(/\s+/).includes('openid') ? undefined : 'Scopes must include "openid".',
  }

  function submit(event: FormEvent) {
    event.preventDefault()
    setSubmitted(true)
    if (Object.values(errors).some(Boolean)) return
    save.mutate(
      {
        id: provider?.id,
        name: name.trim(),
        issuer: issuer.trim(),
        clientId: clientId.trim(),
        ...(clientSecret ? { clientSecret } : {}),
        scopes: scopes.trim(),
        enabled,
        createAccounts,
      },
      { onSuccess: (saved) => (provider ? onClose() : setCreated(saved)) },
    )
  }

  if (created) {
    return (
      <Dialog open onOpenChange={(open) => !open && onClose()}>
        <DialogContent
          key="added"
          className={`${styles.dialog} settings-dialog`}
          title={`${created.name} was added`}
          description="One step left: at the provider, add this address to the client's allowed redirect URIs. Sign-in will not work until you do."
        >
          <div className={styles.form}>
            <CopyField label="Redirect URI" value={created.callbackUrl} />
            <div className={styles.footer}>
              <ArcButton size="sm" data-arc-primary="" onClick={onClose}>Done</ArcButton>
            </div>
          </div>
        </DialogContent>
      </Dialog>
    )
  }

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent
        className={`${styles.dialog} settings-dialog`}
        onOpenAutoFocus={(event) => {
          event.preventDefault()
          document.getElementById('sso-provider-name')?.focus()
        }}
        title={provider ? `Edit ${provider.name}` : 'Add a single sign-on provider'}
        description="Create a client (sometimes called an application) for Sprout at your provider, then enter its details here."
      >
        <form onSubmit={submit} noValidate className={styles.form}>
          <Input
            id="sso-provider-name"
            label="Name"
            value={name}
            onChange={(event) => setName(event.target.value)}
            maxLength={60}
            placeholder="e.g. Company SSO"
            description={`Shown on the sign-in button: "Continue with ${name.trim() || '…'}".`}
            error={submitted ? errors.name : undefined}
          />
          <Input
            label="Issuer"
            type="url"
            value={issuer}
            onChange={(event) => setIssuer(event.target.value)}
            placeholder="https://id.example.com/realms/main"
            description="Sprout reads the rest of the provider's settings from here."
            error={submitted ? errors.issuer : undefined}
          />
          <Input
            label="Client ID"
            value={clientId}
            onChange={(event) => setClientId(event.target.value)}
            autoComplete="off"
            error={submitted ? errors.clientId : undefined}
          />
          <Input
            label="Client secret"
            type="password"
            value={clientSecret}
            onChange={(event) => setClientSecret(event.target.value)}
            autoComplete="off"
            description={provider ? 'Leave empty to keep the current secret.' : undefined}
            error={submitted ? errors.clientSecret : undefined}
          />
          <Input
            label="Scopes"
            value={scopes}
            onChange={(event) => setScopes(event.target.value)}
            description="Separated by spaces. Sprout needs the person's email and name."
            error={submitted ? errors.scopes : undefined}
          />
          {provider && (
            <div className="flex flex-col gap-1.5">
              <p className="text-sm font-medium">Redirect URI</p>
              <CopyField label="Redirect URI" value={provider.callbackUrl} />
              <p className="text-sm text-muted-foreground">Must be allowed for the client at the provider.</p>
            </div>
          )}
          <Toggle
            label="Create accounts for new people"
            description="When off, only people who already have a Sprout account with the same email can sign in this way."
            checked={createAccounts}
            onChange={setCreateAccounts}
          />
          <Toggle
            label="Show on the sign-in page"
            description="Turn off to stop sign-ins through this provider without removing it."
            checked={enabled}
            onChange={setEnabled}
          />
          {save.isError && (
            <p role="alert" className="text-sm text-destructive">
              {messageOf(save.error, 'The provider could not be saved. Try again.')}
            </p>
          )}
          <div className={styles.footer}>
            <ArcButton size="sm" type="button" variant="ghost" onClick={onClose}>
              Cancel
            </ArcButton>
            <ArcButton size="sm" data-arc-primary="" type="submit" disabled={save.isPending}>
              {save.isPending ? 'Saving…' : provider ? 'Save changes' : 'Add provider'}
            </ArcButton>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  )
}

// ---------------------------------------------------------------------------
// Administrators

export function People() {
  const session = useSession()
  const users = useQuery(usersQuery)
  const setAdmin = useSetAdmin()

  return (
    <Section
      title="People"
      description="Everyone with an account here. Administrators can change these settings; it does not give them access to other people's workspaces."
    >
      {users.isPending ? (
        <div aria-busy="true" aria-label="Loading people" className="flex flex-col gap-2">
          <Skeleton className="h-12" />
          <Skeleton className="h-12" />
        </div>
      ) : users.isError ? (
        <ErrorState title="People could not be loaded" onRetry={() => users.refetch()} />
      ) : (
        <ul className="rounded-lg border">
          {users.data.map((user) => (
            <li key={user.id} className={row}>
              <PersonAvatar name={user.name} className="size-7" />
              <div className="min-w-0 flex-1">
                <p className="truncate font-medium">
                  {user.name}
                  {user.id === session?.user.id && (
                    <span className="font-normal text-muted-foreground"> (you)</span>
                  )}
                </p>
                <p className="truncate text-xs text-muted-foreground">{user.email}</p>
              </div>
              {user.isAdmin && <span className="text-xs text-muted-foreground">Administrator</span>}
              {user.id !== session?.user.id && (
                <Button
                  variant="outline"
                  size="xs"
                  disabled={setAdmin.isPending}
                  onClick={() => setAdmin.mutate({ id: user.id, isAdmin: !user.isAdmin })}
                >
                  {user.isAdmin ? 'Remove administrator' : 'Make administrator'}
                </Button>
              )}
            </li>
          ))}
        </ul>
      )}
      {setAdmin.isError && (
        <p role="alert" className="text-sm text-destructive">
          That could not be changed. Try again.
        </p>
      )}
    </Section>
  )
}
