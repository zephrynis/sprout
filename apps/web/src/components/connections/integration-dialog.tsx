import { useState, type FormEvent } from 'react'
import { CopyField } from '@/components/settings/copy-field'
import { messageOf } from '@/components/settings/form-footer'
import { Toggle } from '@/components/settings/toggle'
import { Button } from '@/components/ui/button/button'
import { Dialog, DialogContent } from '@/components/ui/dialog/dialog'
import formStyles from '@/components/ui/form-dialog.module.css'
import { Input } from '@/components/ui/input/input'
import { Select } from '@/components/ui/select/select'
import type { Integration, IntegrationSettings } from '@/lib/api/client'
import { useSaveIntegration } from '@/lib/api/queries'
import styles from './connections.module.css'
import { focusFirstField } from './focus-first-field'
import { GitHubAppForm } from './github-app-dialog'

/** How to register Sprout by hand, for services where that is how sign-in is set up. */
const REGISTER: Record<string, { path: string; steps: string }> = {
  gitlab: {
    path: '/-/user_settings/applications',
    steps: 'Keep "Confidential" ticked and choose the read_api and api scopes; api is only asked of people who want to act from Sprout. A group or the whole server can own the application instead.',
  },
  forgejo: {
    path: '/user/settings/applications',
    steps: 'Create an OAuth2 application there and keep "Confidential client" ticked. This is optional: access tokens are safer, because Forgejo cannot limit a sign-in.',
  },
}

/** Adds a service, or edits the one given. After adding, it goes on to setting up sign-in. */
export function IntegrationDialog({
  integration,
  settings,
  onClose,
}: {
  integration: Integration | null
  settings: IntegrationSettings
  onClose: () => void
}) {
  /** Set after adding, to go on with the same form. */
  const [added, setAdded] = useState<Integration | null>(null)
  const current = added ?? integration
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent
        className={formStyles.dialog}
        onOpenAutoFocus={focusFirstField}
        title={added ? `${added.name} was added` : integration ? `Edit ${integration.name}` : 'Add a service'}
        description={
          added
            ? 'People can connect with an access token now. To let them sign in too, finish the step below, or close this and do it later.'
            : 'People choose from the services you add here, and connect their own accounts.'
        }
      >
        {added ? (
          <SignInStep integration={added} settings={settings} onClose={onClose} />
        ) : (
          <DetailsForm key={current?.id ?? 'new'} integration={current} settings={settings} onAdded={setAdded} onClose={onClose} />
        )}
      </DialogContent>
    </Dialog>
  )
}

function DetailsForm({
  integration,
  settings,
  onAdded,
  onClose,
}: {
  integration: Integration | null
  settings: IntegrationSettings
  onAdded: (integration: Integration) => void
  onClose: () => void
}) {
  const save = useSaveIntegration()
  const [providerId, setProviderId] = useState(integration?.provider ?? settings.providers[0].id)
  const provider = settings.providers.find(({ id }) => id === providerId) ?? settings.providers[0]
  const [name, setName] = useState(integration?.name ?? provider.name)
  const [baseUrl, setBaseUrl] = useState(integration?.baseUrl ?? provider.defaultUrl ?? '')
  const [allowPrivateNetwork, setAllowPrivateNetwork] = useState(integration?.allowPrivateNetwork ?? false)
  const [enabled, setEnabled] = useState(integration?.enabled ?? true)
  const [actionsEnabled, setActionsEnabled] = useState(integration?.actionsEnabled ?? true)
  const [clientId, setClientId] = useState(integration?.clientId ?? '')
  const [clientSecret, setClientSecret] = useState('')
  const [submitted, setSubmitted] = useState(false)
  const editsClient = integration !== null && provider.signIn === 'oauth'
  const hasConnections = integration !== null && integration.connections.personal + integration.connections.workspace > 0

  const errors = {
    name: name.trim() ? undefined : 'Enter a name.',
    baseUrl: !/^https?:\/\/\S+$/.test(baseUrl.trim())
      ? 'Enter the address, starting with https://.'
      : baseUrl.trim().startsWith('http:') && !allowPrivateNetwork
        ? 'Use https, or allow a private network address below.'
        : undefined,
    clientSecret:
      editsClient && clientId.trim() && !clientSecret && clientId.trim() !== integration.clientId
        ? 'Enter the secret that belongs to this client ID.'
        : undefined,
  }

  function chooseProvider(id: string) {
    const next = settings.providers.find((candidate) => candidate.id === id)
    if (!next) return
    // Follow the choice, unless they typed something of their own.
    if (name === provider.name) setName(next.name)
    if (baseUrl === (provider.defaultUrl ?? '')) setBaseUrl(next.defaultUrl ?? '')
    setProviderId(id)
  }

  function submit(event: FormEvent) {
    event.preventDefault()
    setSubmitted(true)
    if (Object.values(errors).some(Boolean)) return
    save.mutate(
      {
        ...(integration ? { id: integration.id } : { provider: providerId }),
        name: name.trim(),
        baseUrl: baseUrl.trim(),
        allowPrivateNetwork,
        enabled,
        // Left out until changed, so that the service's own default stays in place.
        ...(integration && actionsEnabled !== integration.actionsEnabled ? { actionsEnabled } : {}),
        ...(editsClient ? { clientId: clientId.trim(), ...(clientSecret ? { clientSecret } : {}) } : {}),
      },
      { onSuccess: (saved) => (integration || provider.signIn === null ? onClose() : onAdded(saved)) },
    )
  }

  return (
    <form onSubmit={submit} noValidate className={formStyles.form}>
      {!integration && (
        <Select
          label="Service"
          value={providerId}
          onValueChange={chooseProvider}
          options={settings.providers.map(({ id, name: label }) => ({ value: id, label }))}
        />
      )}
      <Input
        label="Name"
        value={name}
        onChange={(event) => setName(event.target.value)}
        maxLength={60}
        description="What people here call it."
        error={submitted ? errors.name : undefined}
      />
      <Input
        label="Address"
        type="url"
        value={baseUrl}
        onChange={(event) => setBaseUrl(event.target.value)}
        disabled={hasConnections}
        placeholder="https://git.example.com"
        description={
          hasConnections
            ? 'Cannot change while there are connections, because their tokens would go to the new server.'
            : provider.defaultUrl
              ? `Change this only for your own ${provider.id === 'github' ? 'GitHub Enterprise Server' : `${provider.name} server`}.`
              : 'For example https://codeberg.org, or your own server.'
        }
        error={submitted ? errors.baseUrl : undefined}
      />
      <Toggle
        label="Allow a private network address"
        description="For a server on your own network. Lets Sprout reach private addresses and use plain http, for this service only."
        checked={allowPrivateNetwork}
        onChange={setAllowPrivateNetwork}
      />
      {integration && (
        <Toggle
          label="Let people use it"
          description="Turn off to stop every connection to it without removing them."
          checked={enabled}
          onChange={setEnabled}
        />
      )}
      {integration && (
        <Toggle
          label="Let people change pull requests from Sprout"
          description={
            integration.actionsProven
              ? 'Commenting, reviewing, merging and so on, each with their own account. Turn off to only allow reading.'
              : `Commenting, reviewing, merging and so on, each with their own account. Not yet tested with a real ${integration.name} server, so it is off unless you turn it on.`
          }
          checked={actionsEnabled}
          onChange={setActionsEnabled}
        />
      )}
      {editsClient && (
        <ClientFields
          integration={integration}
          clientId={clientId}
          onClientId={setClientId}
          clientSecret={clientSecret}
          onClientSecret={setClientSecret}
          error={submitted ? errors.clientSecret : undefined}
        />
      )}
      {integration?.app && (
        <p className={styles.note}>
          People sign in through the GitHub App{' '}
          {integration.app.url ? (
            <a className={styles.link} href={integration.app.url} target="_blank" rel="noreferrer">
              {integration.app.name}
            </a>
          ) : (
            integration.app.name
          )}
          . Its permissions and owner are managed on GitHub.
        </p>
      )}
      {save.isError && (
        <p role="alert" className="text-sm text-destructive">
          {messageOf(save.error, 'The service could not be saved. Try again.')}
        </p>
      )}
      <div className={formStyles.footer}>
        <Button size="sm" type="button" variant="ghost" onClick={onClose}>
          Cancel
        </Button>
        <Button size="sm" data-primary="" type="submit" disabled={save.isPending}>
          {save.isPending ? 'Saving…' : integration ? 'Save changes' : 'Add service'}
        </Button>
      </div>
    </form>
  )
}

/** The step after adding: an app Sprout creates, or an application registered by hand. */
function SignInStep({
  integration,
  settings,
  onClose,
}: {
  integration: Integration
  settings: IntegrationSettings
  onClose: () => void
}) {
  const save = useSaveIntegration()
  const [clientId, setClientId] = useState('')
  const [clientSecret, setClientSecret] = useState('')
  const provider = settings.providers.find(({ id }) => id === integration.provider)

  if (!settings.hasPublicAddress) {
    return (
      <div className={formStyles.form}>
        <p className={styles.note} data-tone="warning">
          Signing in needs PUBLIC_URL to be set for the API first, so the service knows where to send people back.
        </p>
        <div className={formStyles.footer}>
          <Button size="sm" data-primary="" onClick={onClose}>
            Done
          </Button>
        </div>
      </div>
    )
  }
  if (provider?.signIn === 'app') return <GitHubAppForm integration={integration} onClose={onClose} cancelLabel="Later" />

  function submit(event: FormEvent) {
    event.preventDefault()
    if (!clientId.trim() || !clientSecret) return
    const { id, name, allowPrivateNetwork, enabled } = integration
    save.mutate({ id, name, allowPrivateNetwork, enabled, clientId: clientId.trim(), clientSecret }, { onSuccess: onClose })
  }
  return (
    <form onSubmit={submit} noValidate className={formStyles.form}>
      <ClientFields
        integration={integration}
        clientId={clientId}
        onClientId={setClientId}
        clientSecret={clientSecret}
        onClientSecret={setClientSecret}
      />
      {save.isError && (
        <p role="alert" className="text-sm text-destructive">
          {messageOf(save.error, 'The details could not be saved. Try again.')}
        </p>
      )}
      <div className={formStyles.footer}>
        <Button size="sm" type="button" variant="ghost" onClick={onClose}>
          Later
        </Button>
        <Button size="sm" data-primary="" type="submit" disabled={save.isPending || !clientId.trim() || !clientSecret}>
          {save.isPending ? 'Saving…' : 'Turn on sign-in'}
        </Button>
      </div>
    </form>
  )
}

function ClientFields({
  integration,
  clientId,
  onClientId,
  clientSecret,
  onClientSecret,
  error,
}: {
  integration: Integration
  clientId: string
  onClientId: (value: string) => void
  clientSecret: string
  onClientSecret: (value: string) => void
  error?: string
}) {
  const register = REGISTER[integration.provider]
  return (
    <>
      <div className={styles.note}>
        <p>
          To let people sign in,{' '}
          <a className={styles.link} href={`${integration.baseUrl}${register?.path ?? ''}`} target="_blank" rel="noreferrer">
            register Sprout at {new URL(integration.baseUrl).host}
          </a>{' '}
          with the redirect address below. {register?.steps}
        </p>
      </div>
      {integration.callbackUrl && (
        <div className="flex flex-col gap-1.5">
          <p className="text-sm font-medium">Redirect URI</p>
          <CopyField label="Redirect URI" value={integration.callbackUrl} />
        </div>
      )}
      <Input
        label={integration.provider === 'gitlab' ? 'Application ID' : 'Client ID'}
        value={clientId}
        onChange={(event) => onClientId(event.target.value)}
        autoComplete="off"
        description={integration.clientId ? 'Empty this to turn signing in off.' : undefined}
      />
      <Input
        label={integration.provider === 'gitlab' ? 'Secret' : 'Client secret'}
        type="password"
        value={clientSecret}
        onChange={(event) => onClientSecret(event.target.value)}
        autoComplete="off"
        description={integration.clientId ? 'Leave empty to keep the current secret.' : undefined}
        error={error}
      />
    </>
  )
}
