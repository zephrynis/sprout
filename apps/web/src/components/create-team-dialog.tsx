import { useNavigate } from '@tanstack/react-router'
import { useState, type FormEvent } from 'react'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { ApiError } from '@/lib/api/client'
import { useCreateTeam } from '@/lib/api/queries'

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
  const key = editedKey ?? suggestKey(name)
  const trimmedName = name.trim()
  const keyValid = KEY_PATTERN.test(key)

  function handleOpenChange(next: boolean) {
    if (!next) {
      setName('')
      setEditedKey(null)
      createTeam.reset()
    }
    onOpenChange(next)
  }

  function handleSubmit(event: FormEvent) {
    event.preventDefault()
    if (!trimmedName || !keyValid || createTeam.isPending) return
    createTeam.mutate(
      { name: trimmedName, key },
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
      <DialogContent className="sm:max-w-sm">
        <form onSubmit={handleSubmit} className="grid gap-4">
          <DialogHeader>
            <DialogTitle>Create a team</DialogTitle>
            <DialogDescription>
              Each team gets its own home, triage, issues, projects and docs.
            </DialogDescription>
          </DialogHeader>
          <div className="grid gap-2">
            <label htmlFor="team-name" className="text-sm font-medium">
              Team name
            </label>
            <Input
              id="team-name"
              value={name}
              onChange={(event) => setName(event.target.value)}
              placeholder="e.g. Platform"
              autoComplete="off"
              autoFocus
            />
          </div>
          <div className="grid gap-2">
            <label htmlFor="team-key" className="text-sm font-medium">
              Team ID
            </label>
            <Input
              id="team-key"
              value={key}
              // Upper-case as you type, and drop anything that is not a letter or digit.
              onChange={(event) => {
                setEditedKey(event.target.value.replace(/[^a-z0-9]/gi, '').toUpperCase())
                // A "that ID is taken" message no longer applies once the ID changes.
                createTeam.reset()
              }}
              placeholder="e.g. PLT"
              autoComplete="off"
              maxLength={10}
              aria-invalid={keyError ? true : undefined}
              aria-describedby="team-key-help"
              className="font-mono"
            />
            <p
              id="team-key-help"
              className={keyError ? 'text-sm text-destructive' : 'text-sm text-muted-foreground'}
            >
              {keyError ??
                `Used in issue numbers, such as ${keyValid ? key : 'PLT'}-12, and in the team's address. It cannot be changed later.`}
            </p>
          </div>
          {createTeam.isError && !keyError && (
            <p role="alert" className="text-sm text-destructive">
              The team could not be created. Try again.
            </p>
          )}
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => handleOpenChange(false)}>
              Cancel
            </Button>
            <Button type="submit" disabled={!trimmedName || !keyValid || createTeam.isPending}>
              {createTeam.isPending ? 'Creating…' : 'Create team'}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}
