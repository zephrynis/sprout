import { useState, type FormEvent } from 'react'
import { messageOf } from '@/components/settings/form-footer'
import { Button } from '@/components/ui/button/button'
import { Dialog, DialogContent } from '@/components/ui/dialog/dialog'
import formStyles from '@/components/ui/form-dialog.module.css'
import { Input } from '@/components/ui/input/input'
import type { AvailableIntegration, Connection, ConnectionAccess, ConnectionOwner, ConnectionSummary } from '@/lib/api/client'
import { useAuthorizeConnection, useUpdateConnection } from '@/lib/api/queries'
import { AccessChoice } from './access-choice'
import { focusFirstField } from './focus-first-field'
import { SignInNote } from './sign-in-note'
import { TokenField } from './token-field'

/** Renames a connection, and gives it new credentials for the same account. */
export function EditConnectionDialog({
  connection,
  owner,
  integration,
  onClose,
}: {
  connection: ConnectionSummary & Partial<Connection>
  owner: ConnectionOwner
  integration: AvailableIntegration
  onClose: () => void
}) {
  const update = useUpdateConnection()
  const authorize = useAuthorizeConnection()
  const [name, setName] = useState(connection.name)
  const [access, setAccess] = useState<ConnectionAccess>(connection.access ?? 'act')
  const [token, setToken] = useState('')
  const [submitted, setSubmitted] = useState(false)
  const expired = connection.status === 'expired'
  const usesToken = connection.method === 'token'
  const canSignIn = !usesToken && integration.methods[owner].includes(connection.method)
  const pending = update.isPending || authorize.isPending
  const failure = update.error ?? authorize.error
  const errors = {
    name: name.trim() ? undefined : 'Enter a name.',
    token: usesToken && expired && !token.trim() ? 'Paste a new token.' : undefined,
  }

  function submit(event: FormEvent) {
    event.preventDefault()
    setSubmitted(true)
    if (errors.name || errors.token) return
    authorize.reset()
    const changes = {
      ...(name.trim() === connection.name ? {} : { name: name.trim() }),
      ...(token.trim() ? { token: token.trim() } : {}),
      ...(owner === 'personal' && access !== connection.access ? { access } : {}),
    }
    if (Object.keys(changes).length === 0) return onClose()
    update.mutate({ id: connection.id, ...changes }, { onSuccess: onClose })
  }

  function signInAgain() {
    update.reset()
    authorize.mutate({ integrationId: integration.id, owner, connectionId: connection.id, ...(owner === 'personal' ? { access } : {}) })
  }

  const signInLabel = connection.method === 'app' ? 'Choose repositories' : 'Sign in again'
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent
        className={formStyles.dialog}
        onOpenAutoFocus={focusFirstField}
        title={`${expired ? 'Reconnect' : 'Edit'} ${connection.name}`}
        description={
          connection.accountName
            ? `Connected to ${connection.accountName} at ${integration.name}. Only the same account can be reconnected.`
            : `Connected to ${integration.name}.`
        }
      >
        <form onSubmit={submit} noValidate className={formStyles.form}>
          <Input
            label="Name"
            value={name}
            onChange={(event) => setName(event.target.value)}
            maxLength={100}
            error={submitted ? errors.name : undefined}
          />
          {owner === 'personal' && <AccessChoice value={access} onChange={setAccess} />}
          {usesToken ? (
            <TokenField
              access={access}
              integration={integration}
              owner={owner}
              value={token}
              onChange={setToken}
              optional={!expired}
              error={submitted ? errors.token : undefined}
            />
          ) : (
            canSignIn && <SignInNote integration={integration} method={connection.method} />
          )}
          {!usesToken && !canSignIn && (
            <p className="text-sm text-muted-foreground">
              Signing in to {integration.name} is not set up at the moment. Ask an administrator.
            </p>
          )}
          {failure && (
            <p role="alert" className="text-sm text-destructive">
              {messageOf(failure, 'That did not work. Try again.')}
            </p>
          )}
          <div className={formStyles.footer}>
            <Button size="sm" type="button" variant="ghost" onClick={onClose}>
              Cancel
            </Button>
            {canSignIn && (
              <Button
                size="sm"
                type="button"
                variant="secondary"
                {...(expired ? { 'data-primary': '' } : {})}
                disabled={pending}
                onClick={signInAgain}
              >
                {authorize.isPending ? 'Opening…' : signInLabel}
              </Button>
            )}
            {!(canSignIn && expired) && (
              <Button size="sm" data-primary="" type="submit" disabled={pending}>
                {update.isPending ? 'Saving…' : 'Save changes'}
              </Button>
            )}
          </div>
        </form>
      </DialogContent>
    </Dialog>
  )
}
