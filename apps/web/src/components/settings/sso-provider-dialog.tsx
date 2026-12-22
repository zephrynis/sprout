import { useState, type FormEvent } from 'react'
import { Button } from '@/components/ui/button/button'
import { Dialog, DialogContent } from '@/components/ui/dialog/dialog'
import styles from '@/components/ui/form-dialog.module.css'
import { Input } from '@/components/ui/input/input'
import type { OidcProvider } from '@/lib/api/client'
import { useSaveProvider } from '@/lib/api/queries'
import { adminMessageOf } from './admin-message'
import { CopyField } from './copy-field'
import { Toggle } from './toggle'

/** Adds a provider, or edits the one given. */
export function SsoProviderDialog({ provider, onClose }: { provider: OidcProvider | null; onClose: () => void }) {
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
          className={styles.dialog}
          title={`${created.name} was added`}
          description="One step left: at the provider, add this address to the client's allowed redirect URIs. Sign-in will not work until you do."
        >
          <div className={styles.form}>
            <CopyField label="Redirect URI" value={created.callbackUrl} />
            <div className={styles.footer}>
              <Button size="sm" data-primary="" onClick={onClose}>Done</Button>
            </div>
          </div>
        </DialogContent>
      </Dialog>
    )
  }

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent
        className={styles.dialog}
        onOpenAutoFocus={(event) => {
          event.preventDefault()
          document.getElementById('sso-provider-name')?.focus()
        }}
        title={provider ? `Edit ${provider.name}` : 'Add a single sign-on provider'}
        description="Create a client (or application) for Sprout at your provider, then enter its details here."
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
            description="Separated by spaces. Sprout needs email and name."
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
              {adminMessageOf(save.error, 'The provider could not be saved. Try again.')}
            </p>
          )}
          <div className={styles.footer}>
            <Button size="sm" type="button" variant="ghost" onClick={onClose}>
              Cancel
            </Button>
            <Button size="sm" data-primary="" type="submit" disabled={save.isPending}>
              {save.isPending ? 'Saving…' : provider ? 'Save changes' : 'Add provider'}
            </Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  )
}
