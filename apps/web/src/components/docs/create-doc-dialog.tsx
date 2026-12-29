import { useNavigate } from '@tanstack/react-router'
import { useState, type FormEvent } from 'react'
import { Button } from '@/components/ui/button/button'
import { Dialog, DialogContent } from '@/components/ui/dialog/dialog'
import styles from '@/components/ui/form-dialog.module.css'
import { Input } from '@/components/ui/input/input'
import { type Team, messageOf } from '@/lib/api/client'
import { useCreateDoc } from '@/lib/sync'

/** The "New document" dialog. Opens the new document once it is created. */
export function CreateDocDialog({ team, open, onOpenChange }: { team: Team; open: boolean; onOpenChange: (open: boolean) => void }) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent title="New document" description={`It is listed under ${team.name}, and everyone in the workspace can read and edit it.`} className={styles.dialog}>
        {/* Mounted only while open, so every opening starts from fresh state. */}
        {open && <CreateDocForm team={team} onDone={() => onOpenChange(false)} />}
      </DialogContent>
    </Dialog>
  )
}

function CreateDocForm({ team, onDone }: { team: Team; onDone: () => void }) {
  const createDoc = useCreateDoc()
  const navigate = useNavigate()
  const [title, setTitle] = useState('')
  const trimmed = title.trim()
  const canSubmit = trimmed !== '' && !createDoc.isPending

  function submit(event: FormEvent) {
    event.preventDefault()
    if (!canSubmit) return
    createDoc.mutate(
      { teamId: team.id, title: trimmed },
      {
        onSuccess: ({ id }) => {
          onDone()
          void navigate({ to: '/docs/$docId', params: { docId: id } })
        },
      },
    )
  }

  return (
    <form className={styles.form} onSubmit={submit}>
      <Input
        label="Title"
        autoFocus
        required
        maxLength={200}
        placeholder="Document title"
        value={title}
        onChange={(event) => {
          setTitle(event.target.value)
          createDoc.reset()
        }}
        error={createDoc.isError ? messageOf(createDoc.error, 'The document could not be created. Try again.') : undefined}
      />
      <div className={styles.footer}>
        <Button type="button" variant="ghost" size="sm" onClick={onDone}>
          Cancel
        </Button>
        <Button type="submit" size="sm" data-primary="" disabled={!canSubmit} loading={createDoc.isPending}>
          Create document
        </Button>
      </div>
    </form>
  )
}
