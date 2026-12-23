import { useState, type FormEvent } from 'react'
import { messageOf } from '@/components/settings/form-footer'
import { Toggle } from '@/components/settings/toggle'
import { Button } from '@/components/ui/button/button'
import { Dialog, DialogContent } from '@/components/ui/dialog/dialog'
import formStyles from '@/components/ui/form-dialog.module.css'
import { Input } from '@/components/ui/input/input'
import type { Integration } from '@/lib/api/client'
import { useStartGitHubApp } from '@/lib/api/queries'
import styles from './connections.module.css'
import { focusFirstField } from './focus-first-field'

/** Sends the browser to GitHub with the app's details filled in. GitHub only takes these as a posted form. */
function postTo({ action, manifest }: { action: string; manifest: string }) {
  const form = document.createElement('form')
  form.method = 'post'
  form.action = action
  const field = document.createElement('input')
  field.type = 'hidden'
  field.name = 'manifest'
  field.value = manifest
  form.append(field)
  document.body.append(form)
  form.submit()
}

export function GitHubAppDialog({ integration, onClose }: { integration: Integration; onClose: () => void }) {
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent
        className={formStyles.dialog}
        onOpenAutoFocus={focusFirstField}
        title="Create a GitHub App"
        description="Lets people sign in to GitHub, and workspaces connect the repositories they choose."
      >
        <GitHubAppForm integration={integration} onClose={onClose} cancelLabel="Cancel" />
      </DialogContent>
    </Dialog>
  )
}

export function GitHubAppForm({
  integration,
  onClose,
  cancelLabel,
}: {
  integration: Integration
  onClose: () => void
  cancelLabel: string
}) {
  const start = useStartGitHubApp()
  const [organization, setOrganization] = useState('')
  const [isPublic, setIsPublic] = useState(false)

  function submit(event: FormEvent) {
    event.preventDefault()
    start.mutate(
      { id: integration.id, public: isPublic, ...(organization.trim() ? { organization: organization.trim() } : {}) },
      { onSuccess: postTo },
    )
  }

  return (
    <form onSubmit={submit} noValidate className={formStyles.form}>
      <p className={styles.note}>
        GitHub shows the app with everything filled in. Choose a name there, confirm, and you come straight back. It asks to read
        checks, commit statuses and issues, and to read and write code, pull requests and Actions, so that people can comment, review and
        merge. Sprout only writes when someone presses a button, as that person, who can do no more than on GitHub itself.
      </p>
      <Input
        label="Organisation (optional)"
        value={organization}
        onChange={(event) => setOrganization(event.target.value)}
        autoComplete="off"
        placeholder="e.g. acme"
        description="The organisation that will own the app, as in its address. Leave empty to own it yourself."
      />
      <Toggle
        label="More than one GitHub account or organisation will use this"
        description="Makes the app public, so other accounts can install it. Otherwise only its owner can. It is not listed on the GitHub Marketplace either way."
        checked={isPublic}
        onChange={setIsPublic}
      />
      {start.isError && (
        <p role="alert" className="text-sm text-destructive">
          {messageOf(start.error, 'That did not work. Try again.')}
        </p>
      )}
      <div className={formStyles.footer}>
        <Button size="sm" type="button" variant="ghost" onClick={onClose}>
          {cancelLabel}
        </Button>
        <Button size="sm" data-primary="" type="submit" disabled={start.isPending || start.isSuccess}>
          {start.isPending || start.isSuccess ? 'Opening GitHub…' : 'Continue to GitHub'}
        </Button>
      </div>
    </form>
  )
}
