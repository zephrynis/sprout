import { useState, type FormEvent } from 'react'
import { messageOf } from '@/components/settings/form-footer'
import { Button } from '@/components/ui/button/button'
import { Dialog, DialogContent } from '@/components/ui/dialog/dialog'
import formStyles from '@/components/ui/form-dialog.module.css'
import { Input } from '@/components/ui/input/input'
import SegmentedControl from '@/components/ui/segmented-control/segmented-control'
import type { AvailableIntegration, ConnectionAccess, ConnectionMethod, ConnectionOwner } from '@/lib/api/client'
import { useAuthorizeConnection, useConnectWithToken } from '@/lib/api/queries'
import { AccessChoice } from './access-choice'
import { focusFirstField } from './focus-first-field'
import { SignInNote } from './sign-in-note'
import { TokenField } from './token-field'

const METHOD_LABEL: Record<ConnectionMethod, string> = { oauth: 'Sign in', app: 'GitHub App', token: 'Access token' }

/** Connects a service, by signing in there or with a pasted token, whichever it offers. */
export function ConnectDialog({
  integration,
  owner,
  onClose,
}: {
  integration: AvailableIntegration
  owner: ConnectionOwner
  onClose: () => void
}) {
  const methods = integration.methods[owner]
  const [method, setMethod] = useState(methods[0])
  const [access, setAccess] = useState<ConnectionAccess>('act')
  const [token, setToken] = useState('')
  const [name, setName] = useState('')
  const [submitted, setSubmitted] = useState(false)
  const authorize = useAuthorizeConnection()
  const connect = useConnectWithToken()
  const pending = authorize.isPending || connect.isPending
  const failure = method === 'token' ? connect.error : authorize.error

  function submit(event: FormEvent) {
    event.preventDefault()
    if (method !== 'token') {
      authorize.mutate({ integrationId: integration.id, owner, ...(owner === 'personal' ? { access } : {}) })
      return
    }
    setSubmitted(true)
    if (!token.trim()) return
    connect.mutate(
      { integrationId: integration.id, owner, token: token.trim(), ...(owner === 'personal' ? { access } : {}), ...(name.trim() ? { name: name.trim() } : {}) },
      { onSuccess: onClose },
    )
  }

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent
        className={formStyles.dialog}
        onOpenAutoFocus={focusFirstField}
        title={`Connect ${integration.name}`}
        description={
          owner === 'personal'
            ? 'Only you can use this connection, in any of your workspaces.'
            : 'Everyone in this workspace can use what this connection reaches.'
        }
      >
        <form onSubmit={submit} noValidate className={formStyles.form}>
          {methods.length > 1 && (
            <SegmentedControl
              label="How to connect"
              fullWidth
              options={methods.map((value) => ({ value, label: METHOD_LABEL[value] }))}
              value={method}
              onValueChange={(value) => setMethod(value as ConnectionMethod)}
            />
          )}
          {owner === 'personal' && (
            <AccessChoice
              value={access}
              onChange={setAccess}
              note={
                integration.provider === 'github' && method === 'oauth' && access === 'identify'
                  ? 'GitHub still gives the sign-in the permissions of the app; Sprout just does not use them.'
                  : undefined
              }
            />
          )}
          {method === 'token' ? (
            <>
              <TokenField
                access={access}
                integration={integration}
                owner={owner}
                value={token}
                onChange={setToken}
                error={submitted && !token.trim() ? 'Paste the token.' : undefined}
              />
              <Input
                label="Name (optional)"
                value={name}
                onChange={(event) => setName(event.target.value)}
                maxLength={100}
                description="Shown in this list. Uses the account's name if left empty."
              />
            </>
          ) : (
            <SignInNote integration={integration} method={method} />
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
            <Button size="sm" data-primary="" type="submit" disabled={pending}>
              {method === 'token' ? (pending ? 'Checking…' : 'Connect') : pending ? 'Opening…' : `Continue to ${integration.name}`}
            </Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  )
}
