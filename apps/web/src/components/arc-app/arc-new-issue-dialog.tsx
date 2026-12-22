import { ArrowDown01Icon } from '@hugeicons/core-free-icons'
import { useQuery } from '@tanstack/react-query'
import { useNavigate } from '@tanstack/react-router'
import { useId, useState, type FormEvent, type KeyboardEvent } from 'react'
import { Avatar } from '@/components/arc-v2/avatar/avatar'
import { Button } from '@/components/arc-v2/button/button'
import { Dialog, DialogContent } from '@/components/arc-v2/dialog/dialog'
import { Input } from '@/components/arc-v2/input/input'
import { Icon } from '@/components/arc-v2/lib/icons'
import { Select } from '@/components/arc-v2/select/select'
import selectStyles from '@/components/arc-v2/select/select.module.css'
import { Textarea } from '@/components/arc-v2/textarea/textarea'
import { labelsQuery, membersQuery, projectsQuery, teamsQuery, useCreateIssue, useCreateLabel } from '@/lib/api/queries'
import type { IssuePriority, IssueStatus, Named } from '@/lib/inbox-data'
import {
  ISSUE_STATUS_LABEL,
  ISSUE_STATUS_ORDER,
  PRIORITY_LABEL,
  PRIORITY_ORDER,
  PriorityGlyph,
  StatusGlyph,
} from './arc-issue-meta'
import { MenuCreateField, MultiMenu } from './arc-issue-menus'
import issueStyles from './arc-issues.module.css'
import styles from './arc-new-issue-dialog.module.css'

const NONE = 'none'

/**
 * The "New issue" dialog, built from Arc's dialog and fields. Same fields as Sprout's own (title, description, team,
 * status, priority, assignee, project, labels); opens the new issue once it is created.
 * `status` presets the status, for a group's "+" button.
 */
export function ArcNewIssueDialog({
  open,
  onOpenChange,
  status,
  initialTeamId,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  initialTeamId?: string
  status?: IssueStatus
}) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent title="New issue" description="Describe the work, then file it with a team." className={styles.dialog}>
        {/* Mounted only while open, so every opening starts from fresh state. */}
        {open && <NewIssueForm initialTeamId={initialTeamId} initialStatus={status ?? 'todo'} onDone={() => onOpenChange(false)} />}
      </DialogContent>
    </Dialog>
  )
}

function NewLabelField({ onCreated }: { onCreated: (label: Named) => void }) {
  const createLabel = useCreateLabel()
  return (
    <MenuCreateField
      placeholder="New label"
      pending={createLabel.isPending}
      error={createLabel.error}
      onCreate={(name) => createLabel.mutate(name, { onSuccess: onCreated })}
    />
  )
}

function NewIssueForm({ initialStatus, initialTeamId, onDone }: { initialTeamId?: string; initialStatus: IssueStatus; onDone: () => void }) {
  const createIssue = useCreateIssue()
  const navigate = useNavigate()
  const labelsId = useId()
  const teams = (useQuery(teamsQuery).data ?? []).filter((team) => team.joined)
  const members = useQuery(membersQuery).data ?? []
  const projects = useQuery(projectsQuery).data ?? []
  const knownLabels = useQuery(labelsQuery).data ?? []

  const [title, setTitle] = useState('')
  const [description, setDescription] = useState('')
  const [pickedTeam, setPickedTeam] = useState<string>()
  const [status, setStatus] = useState<IssueStatus>(initialStatus)
  const [priority, setPriority] = useState<IssuePriority>('none')
  const [assigneeId, setAssigneeId] = useState(NONE)
  const [projectId, setProjectId] = useState(NONE)
  const [labels, setLabels] = useState<Named[]>([])

  // Default to the first team once teams have loaded, unless one was picked.
  const teamId = pickedTeam ?? initialTeamId ?? teams[0]?.id
  const trimmed = title.trim()
  const canSubmit = trimmed !== '' && teamId !== undefined && !createIssue.isPending
  // Labels just created are shown before the label list refetches.
  const allLabels = [...knownLabels, ...labels.filter((label) => !knownLabels.some((known) => known.id === label.id))]

  function submit(event?: FormEvent) {
    event?.preventDefault()
    if (!canSubmit) return
    const assignee = members.find((member) => member.id === assigneeId)
    const project = projects.find((candidate) => candidate.id === projectId)
    createIssue.mutate(
      {
        teamId,
        title: trimmed,
        description,
        status,
        priority,
        assignee: assignee ? { id: assignee.id, name: assignee.name } : null,
        project: project ? { id: project.id, name: project.name } : null,
        labels,
      },
      {
        onSuccess: (issue) => {
          onDone()
          void navigate({ to: '/issues/$issueKey', params: { issueKey: issue.key } })
        },
      },
    )
  }

  /** Ctrl or Cmd with Enter creates the issue from anywhere in the form. */
  function submitOnModEnter(event: KeyboardEvent) {
    if (event.key !== 'Enter' || !(event.metaKey || event.ctrlKey)) return
    event.preventDefault()
    submit()
  }

  const labelSummary = labels.length === 0 ? 'No labels' : labels.map((label) => label.name).join(', ')

  return (
    <form className={styles.form} onSubmit={submit} onKeyDown={submitOnModEnter}>
      <Input
        label="Title"
        autoFocus
        required
        placeholder="Issue title"
        value={title}
        onChange={(event) => {
          setTitle(event.target.value)
          createIssue.reset()
        }}
      />
      <Textarea
        label="Description"
        placeholder="Add a description"
        rows={3}
        value={description}
        onChange={(event) => setDescription(event.target.value)}
      />
      <div className={styles.pair}>
        <Select
          label="Team"
          value={teamId ?? ''}
          placeholder="Loading teams"
          onValueChange={setPickedTeam}
          options={teams.map((team) => ({ value: team.id, label: team.name }))}
        />
        <Select
          label="Status"
          value={status}
          onValueChange={(value) => setStatus(value as IssueStatus)}
          options={ISSUE_STATUS_ORDER.map((value) => ({
            value,
            label: ISSUE_STATUS_LABEL[value],
            icon: <StatusGlyph status={value} className={issueStyles.glyph} />,
          }))}
        />
      </div>
      <div className={styles.pair}>
        <Select
          label="Priority"
          value={priority}
          onValueChange={(value) => setPriority(value as IssuePriority)}
          options={PRIORITY_ORDER.map((value) => ({
            value,
            label: PRIORITY_LABEL[value],
            icon: <PriorityGlyph priority={value} className={issueStyles.glyph} />,
          }))}
        />
        <Select
          label="Assignee"
          value={assigneeId}
          onValueChange={setAssigneeId}
          options={[
            { value: NONE, label: 'Unassigned' },
            ...members.map((member) => ({
              value: member.id,
              label: member.name,
              icon: <Avatar name={member.name} size="sm" className={styles.optionAvatar} />,
            })),
          ]}
        />
      </div>
      <div className={styles.pair}>
        <Select
          label="Project"
          value={projectId}
          onValueChange={setProjectId}
          options={[{ value: NONE, label: 'No project' }, ...projects.map((project) => ({ value: project.id, label: project.name }))]}
        />
        <div className={selectStyles.field}>
          <label htmlFor={labelsId}>Labels</label>
          <MultiMenu
            label="Labels"
            options={allLabels.map((label) => ({ value: label.id, label: label.name }))}
            value={labels.map((label) => label.id)}
            onChange={(ids) => setLabels(allLabels.filter((label) => ids.includes(label.id)))}
            empty="No labels yet"
            footer={<NewLabelField onCreated={(label) => setLabels((current) => [...current, label])} />}
            trigger={
              <button type="button" id={labelsId} className={selectStyles.trigger}>
                <span className={styles.labelsValue} data-placeholder={labels.length === 0 || undefined}>
                  {labelSummary}
                </span>
                <Icon icon={ArrowDown01Icon} size={16} className={selectStyles.chevron} />
              </button>
            }
          />
        </div>
      </div>
      <div className={styles.footer}>
        {createIssue.isError && (
          <p role="alert" className={styles.error}>
            The issue could not be created. Try again.
          </p>
        )}
        <Button type="button" variant="ghost" size="sm" onClick={onDone}>
          Cancel
        </Button>
        <Button type="submit" size="sm" data-arc-primary="" disabled={!canSubmit} loading={createIssue.isPending}>
          Create issue
        </Button>
      </div>
    </form>
  )
}
