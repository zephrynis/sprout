import { useNavigate } from '@tanstack/react-router'
import { useState, type FormEvent } from 'react'
import { Dialog, DialogContent } from '@/components/ui/dialog/dialog'
import { Checkbox } from '@/components/ui/checkbox/checkbox'
import { Input } from '@/components/ui/input/input'
import styles from '@/components/ui/form-dialog.module.css'
import { Button } from '@/components/ui/button/button'
import { ApiError } from '@/lib/api/client'
import { useCreateTeam } from '@/lib/sync'

const suggestKey = (name: string) => name.replace(/[^a-z0-9]/gi, '').slice(0, 3).toUpperCase()

const KEY_PATTERN = /^[A-Z0-9]{2,10}$/

export function CreateTeamDialog({
  open,
  onOpenChange,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
}) {
  const createTeam = useCreateTeam()
  const navigate = useNavigate()
  const [name, setName] = useState('')
  /** `null` until the ID field is edited; until then it follows the name. */
  const [editedKey, setEditedKey] = useState<string | null>(null)
  const [isPrivate, setIsPrivate] = useState(false)
  const key = editedKey ?? suggestKey(name)
  const trimmedName = name.trim()
  const keyValid = KEY_PATTERN.test(key)

  function handleOpenChange(next: boolean) {
    if (!next) {
      setName('')
      setEditedKey(null)
      setIsPrivate(false)
      createTeam.reset()
    }
    onOpenChange(next)
  }

  function handleSubmit(event: FormEvent) {
    event.preventDefault()
    if (!trimmedName || !keyValid || createTeam.isPending) return
    createTeam.mutate(
      { name: trimmedName, key, isPrivate },
      {
        onSuccess: (team) => {
          handleOpenChange(false)
          void navigate({ to: '/teams/$teamKey/issues', params: { teamKey: team.key } })
        },
      },
    )
  }

  // Only complain about the ID once something has been typed into it or the name.
  const keyError =
    key !== '' && !keyValid
      ? 'Use 2 to 10 letters and digits.'
      : createTeam.error instanceof ApiError && createTeam.error.code === 'key_taken'
        ? createTeam.error.message
        : undefined

  return (
    <Dialog open={open} onOpenChange={handleOpenChange}>
      <DialogContent
        title="Create a team"
        description="Each team gets its own home, triage, issues, projects and docs."
        className={styles.dialog}
        onOpenAutoFocus={(event) => {
          event.preventDefault()
          document.getElementById('team-name')?.focus()
        }}
      >
        <form onSubmit={handleSubmit} className={styles.form}>
          <Input
            label="Team name"
            id="team-name"
            value={name}
            onChange={(event) => setName(event.target.value)}
            placeholder="e.g. Platform"
            autoComplete="off"
          />
          <Input
            label="Team ID"
            id="team-key"
            value={key}
            onChange={(event) => {
              setEditedKey(event.target.value.replace(/[^a-z0-9]/gi, '').toUpperCase())
              createTeam.reset()
            }}
            placeholder="e.g. PLT"
            autoComplete="off"
            maxLength={10}
            error={keyError}
            description={keyError ? undefined : `Used in issue numbers, such as ${keyValid ? key : 'PLT'}-12, and in the team's address. It cannot be changed later.`}
            className="font-mono"
          />
          <Checkbox
            label="Private"
            description="Only people who are added can see the team and what is in it. Workspace owners cannot either."
            checked={isPrivate}
            onCheckedChange={(checked) => setIsPrivate(checked === true)}
          />
          {createTeam.isError && !keyError && (
            <p role="alert" className="text-sm text-[var(--danger)]">
              The team could not be created. Try again.
            </p>
          )}
          <div className={styles.footer}>
            <Button type="button" variant="ghost" size="sm" onClick={() => handleOpenChange(false)}>
              Cancel
            </Button>
            <Button size="sm" data-primary="" type="submit" disabled={!trimmedName || !keyValid || createTeam.isPending}>
              {createTeam.isPending ? 'Creating…' : 'Create team'}
            </Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  )
}
