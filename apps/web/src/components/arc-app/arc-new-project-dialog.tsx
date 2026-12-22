import { ArrowDown01Icon } from '@hugeicons/core-free-icons'
import { Icon } from '@/components/arc-v2/lib/icons'
import selectStyles from '@/components/arc-v2/select/select.module.css'
import { MultiMenu } from './arc-issue-menus'
import { useQuery } from '@tanstack/react-query'
import { useNavigate } from '@tanstack/react-router'
import { useState, type FormEvent, type KeyboardEvent } from 'react'
import { Button } from '@/components/arc-v2/button/button'
import { DatePicker } from '@/components/arc-v2/date-picker/date-picker'
import { Dialog, DialogContent } from '@/components/arc-v2/dialog/dialog'
import { Input } from '@/components/arc-v2/input/input'
import { Select } from '@/components/arc-v2/select/select'
import { Textarea } from '@/components/arc-v2/textarea/textarea'
import { ApiError, type ProjectStatus } from '@/lib/api/client'
import { membersQuery, teamsQuery, useCreateProject } from '@/lib/api/queries'
import { STATUS, STATUS_ORDER } from './arc-project-meta'
import styles from './arc-new-issue-dialog.module.css'

const NONE = 'none'

/** A local calendar date as `YYYY-MM-DD`, the shape the API stores target dates in. */
function toISODate(date: Date) {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`
}

/** The "New project" dialog, built from Arc's dialog and fields. Opens the new project once it is created. */
export function ArcNewProjectDialog({ open, onOpenChange, initialTeamId }: { initialTeamId?: string; open: boolean; onOpenChange: (open: boolean) => void }) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        title="New project"
        description="Group issues from any team around one goal."
        className={styles.dialog}
        // While the calendar is open, Escape closes just the calendar.
        onEscapeKeyDown={(event) => {
          if (document.querySelector('[popover]:popover-open')) event.preventDefault()
        }}
      >
        {/* Mounted only while open, so every opening starts from fresh state. */}
        {open && <NewProjectForm initialTeamId={initialTeamId} onDone={() => onOpenChange(false)} />}
      </DialogContent>
    </Dialog>
  )
}

function NewProjectForm({ initialTeamId, onDone }: { initialTeamId?: string; onDone: () => void }) {
  const createProject = useCreateProject()
  const navigate = useNavigate()
  const members = useQuery(membersQuery).data ?? []
  const teams = useQuery(teamsQuery).data ?? []
  const [name, setName] = useState('')
  const [description, setDescription] = useState('')
  const [status, setStatus] = useState<ProjectStatus>('planned')
  const [leadId, setLeadId] = useState(NONE)
  const [teamIds, setTeamIds] = useState<string[]>(initialTeamId ? [initialTeamId] : [])
  const [targetDate, setTargetDate] = useState<Date | undefined>()
  const trimmed = name.trim()
  const canSubmit = trimmed !== '' && !createProject.isPending

  function submit(event?: FormEvent) {
    event?.preventDefault()
    if (!canSubmit) return
    const lead = members.find((member) => member.id === leadId)
    createProject.mutate(
      {
        name: trimmed,
        description,
        status,
        lead: lead ? { id: lead.id, name: lead.name } : null,
        targetDate: targetDate ? toISODate(targetDate) : null,
        teamIds,
      },
      {
        onSuccess: (project) => {
          onDone()
          void navigate({ to: '/projects/$projectId', params: { projectId: project.id } })
        },
      },
    )
  }

  /** Ctrl or Cmd with Enter creates the project from anywhere in the form. */
  function submitOnModEnter(event: KeyboardEvent) {
    if (event.key !== 'Enter' || !(event.metaKey || event.ctrlKey)) return
    event.preventDefault()
    submit()
  }

  const error = createProject.isError
    ? createProject.error instanceof ApiError && createProject.error.status === 409
      ? createProject.error.message
      : 'The project could not be created. Try again.'
    : undefined

  return (
    <form className={styles.form} onSubmit={submit} onKeyDown={submitOnModEnter}>
      <Input
        label="Name"
        autoFocus
        required
        maxLength={60}
        placeholder="Project name"
        value={name}
        onChange={(event) => {
          setName(event.target.value)
          createProject.reset()
        }}
        error={error}
      />
      <Textarea
        label="Description"
        placeholder="What is this project for?"
        rows={3}
        value={description}
        onChange={(event) => setDescription(event.target.value)}
      />
      <div className={styles.pair}>
        <Select
          label="Status"
          value={status}
          onValueChange={(value) => setStatus(value as ProjectStatus)}
          options={STATUS_ORDER.map((value) => ({ value, label: STATUS[value].label }))}
        />
        <Select
          label="Lead"
          value={leadId}
          onValueChange={setLeadId}
          options={[{ value: NONE, label: 'No lead' }, ...members.map((member) => ({ value: member.id, label: member.name }))]}
        />
      </div>
      <div className={styles.pair}>
        {initialTeamId ? (
          <div className={selectStyles.field}>
            <span>Teams</span>
            <MultiMenu
              label="Teams"
              options={teams.map(team => ({ value: team.id, label: team.name }))}
              value={teamIds}
              onChange={setTeamIds}
              empty="No teams"
              trigger={
                <button type="button" className={selectStyles.trigger} aria-label="Teams">
                  <span className="truncate">{teams.filter(team => teamIds.includes(team.id)).map(team => team.name).join(', ') || 'No team'}</span>
                  <Icon icon={ArrowDown01Icon} size={16} className={selectStyles.chevron} />
                </button>
              }
            />
          </div>
        ) : (
          <Select
            label="Team"
            value={teamIds[0] ?? NONE}
            onValueChange={id => setTeamIds(id === NONE ? [] : [id])}
            options={[{ value: NONE, label: 'No team' }, ...teams.map((team) => ({ value: team.id, label: team.name }))]}
          />
        )}
        <DatePicker floating label="Target date" placeholder="No date" value={targetDate} onChange={setTargetDate} />
      </div>
      <div className={styles.footer}>
        <Button type="button" variant="ghost" size="sm" onClick={onDone}>
          Cancel
        </Button>
        <Button type="submit" size="sm" data-arc-primary="" disabled={!canSubmit} loading={createProject.isPending}>
          Create project
        </Button>
      </div>
    </form>
  )
}
