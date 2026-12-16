import { useNavigate } from '@tanstack/react-router'
import { useState, type FormEvent, type KeyboardEvent } from 'react'
import { AssigneePicker, DatePicker, OptionPicker, TeamsPicker } from '@/components/issues/property-pickers'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog'
import { ApiError, type ProjectStatus } from '@/lib/api/client'
import { useCreateProject } from '@/lib/api/queries'
import type { Named } from '@/lib/inbox-data'
import { PROJECT_STATUS, PROJECT_STATUS_ORDER } from './project-meta'

export function ProjectStatusPicker({
  value,
  onChange,
  variant,
}: {
  value: ProjectStatus
  onChange: (status: ProjectStatus) => void
  variant?: 'row' | 'chip'
}) {
  const current = PROJECT_STATUS[value]
  return (
    <OptionPicker
      label="Status"
      variant={variant}
      value={value}
      onChange={(status) => onChange(status as ProjectStatus)}
      options={PROJECT_STATUS_ORDER.map((status) => {
        const meta = PROJECT_STATUS[status]
        return { value: status, label: meta.label, icon: <meta.icon className={meta.className} /> }
      })}
    >
      <current.icon className={current.className} />
      <span className="truncate">{current.label}</span>
    </OptionPicker>
  )
}

/** The "New project" dialog. Opens the new project's page once it is created. */
export function CreateProjectDialog({
  open,
  onOpenChange,
  teamId,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  /** The team the project starts out belonging to, when opened from a team's page. */
  teamId?: string
}) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="top-1/4 translate-y-0 gap-0 p-0 sm:max-w-xl">
        <DialogTitle className="px-4 pt-4 text-sm font-medium">New project</DialogTitle>
        <DialogDescription className="sr-only">
          Give the project a name, then optionally a description, teams, status, lead and target date.
        </DialogDescription>
        {/* Mounted only while open, so every opening starts from fresh state. */}
        {open && <CreateProjectForm teamId={teamId} onDone={() => onOpenChange(false)} />}
      </DialogContent>
    </Dialog>
  )
}

function CreateProjectForm({ teamId, onDone }: { teamId?: string; onDone: () => void }) {
  const createProject = useCreateProject()
  const navigate = useNavigate()
  const [name, setName] = useState('')
  const [description, setDescription] = useState('')
  const [status, setStatus] = useState<ProjectStatus>('planned')
  const [lead, setLead] = useState<Named | null>(null)
  const [targetDate, setTargetDate] = useState<string | null>(null)
  const [teamIds, setTeamIds] = useState<string[]>(teamId ? [teamId] : [])
  const trimmed = name.trim()
  const canSubmit = trimmed !== '' && !createProject.isPending

  function submit(event?: FormEvent) {
    event?.preventDefault()
    if (!canSubmit) return
    createProject.mutate(
      { name: trimmed, description, status, lead, targetDate, teamIds },
      {
        onSuccess: (project) => {
          onDone()
          void navigate({ to: '/projects/$projectId', params: { projectId: project.id } })
        },
      },
    )
  }

  /** Ctrl or Cmd with Enter creates the project from anywhere in the form, as in the new-issue dialog. */
  function submitOnModEnter(event: KeyboardEvent) {
    if (event.key !== 'Enter' || !(event.metaKey || event.ctrlKey)) return
    // Enter in the name field also submits the form natively; without this it would be created twice.
    event.preventDefault()
    submit()
  }

  return (
    <form onSubmit={submit} onKeyDown={submitOnModEnter} className="flex flex-col">
      <div className="flex flex-col gap-1 px-4 pt-2 pb-3">
        <input
          autoFocus
          value={name}
          onChange={(event) => {
            setName(event.target.value)
            createProject.reset()
          }}
          maxLength={60}
          placeholder="Project name"
          aria-label="Name"
          className="bg-transparent text-lg font-medium outline-none placeholder:text-muted-foreground/70"
        />
        <textarea
          value={description}
          onChange={(event) => setDescription(event.target.value)}
          placeholder="What is this project for?"
          aria-label="Description"
          className="field-sizing-content max-h-64 min-h-16 resize-none bg-transparent text-sm outline-none placeholder:text-muted-foreground/70"
        />
      </div>
      <div className="flex flex-wrap items-center gap-1.5 px-4 pb-3">
        <TeamsPicker variant="chip" value={teamIds} onChange={setTeamIds} />
        <ProjectStatusPicker variant="chip" value={status} onChange={setStatus} />
        <AssigneePicker variant="chip" label="Lead" emptyLabel="No lead" value={lead} onChange={setLead} />
        <DatePicker
          variant="chip"
          label="Target date"
          emptyLabel="No target date"
          value={targetDate}
          onChange={setTargetDate}
        />
      </div>
      <div className="flex items-center justify-end gap-3 border-t px-4 py-3">
        {createProject.isError && (
          <p role="alert" className="mr-auto text-sm text-destructive">
            {createProject.error instanceof ApiError && createProject.error.status === 409
              ? createProject.error.message
              : 'The project could not be created. Try again.'}
          </p>
        )}
        <Button type="submit" size="sm" disabled={!canSubmit}>
          {createProject.isPending ? 'Creating…' : 'Create project'}
        </Button>
      </div>
    </form>
  )
}
