import { ArrowDown01Icon, Folder01Icon, Globe02Icon } from '@hugeicons/core-free-icons'
import { useQuery } from '@tanstack/react-query'
import { useNavigate } from '@tanstack/react-router'
import { useId, useRef, useState, type FormEvent, type KeyboardEvent } from 'react'
import { MentionMenu } from '@/components/markdown/mention-menu'
import { Avatar } from '@/components/ui/avatar/avatar'
import { Button } from '@/components/ui/button/button'
import { Dialog, DialogContent } from '@/components/ui/dialog/dialog'
import styles from '@/components/ui/form-dialog.module.css'
import { Input } from '@/components/ui/input/input'
import { Icon } from '@/components/ui/lib/icons'
import { MenuCreateField, MultiMenu, NONE } from '@/components/ui/option-menu'
import { Select } from '@/components/ui/select/select'
import selectStyles from '@/components/ui/select/select.module.css'
import { Textarea } from '@/components/ui/textarea/textarea'
import type { Project } from '@/lib/api/client'
import { labelsQuery, membersQuery, projectsQuery, statusesQuery, teamsQuery, useCreateIssue, useCreateLabel } from '@/lib/api/queries'
import type { Issue, IssuePriority, Named } from '@/lib/types'
import { PRIORITY_LABEL, PRIORITY_ORDER, PriorityGlyph } from './issue-meta'
import { statusOptions } from './issue-pickers'

/** The "New issue" dialog. Opens the new issue once it is created, unless it is a sub-issue. */
export function CreateIssueDialog({
  open,
  onOpenChange,
  statusId,
  initialTeamId,
  project,
  parent,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  initialTeamId?: string
  /** Presets the status, for a group's "+" button. */
  statusId?: string
  /** Files the issue under this project, which is then shown rather than asked. */
  project?: Project
  /** Makes it a sub-issue of this one, starting in the same team and project. */
  parent?: Issue
}) {
  const purpose = parent
    ? `Part of ${parent.key}: ${parent.title}`
    : project
      ? `Filed under ${project.name}.`
      : 'Describe the work, then file it with a team.'
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        title={parent ? 'New sub-issue' : 'New issue'}
        description={purpose}
        className={styles.dialog}
      >
        {/* Mounted only while open, so every opening starts from fresh state. */}
        {open && (
          <CreateIssueForm
            initialTeamId={initialTeamId}
            initialStatusId={statusId}
            project={project}
            parent={parent}
            onDone={() => onOpenChange(false)}
          />
        )}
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

function CreateIssueForm({
  initialStatusId,
  initialTeamId,
  project,
  parent,
  onDone,
}: {
  initialTeamId?: string
  initialStatusId?: string
  project?: Project
  parent?: Issue
  onDone: () => void
}) {
  const createIssue = useCreateIssue()
  const navigate = useNavigate()
  const labelsId = useId()
  const allTeams = useQuery(teamsQuery)
  const teams = (allTeams.data ?? []).filter((team) => team.joined || team.id === initialTeamId)
  const hasNoTeam = allTeams.data !== undefined && teams.length === 0
  const teamsFailed = allTeams.isError && !allTeams.data
  const members = useQuery(membersQuery).data ?? []
  const loadedProjects = useQuery(projectsQuery).data
  const knownProjects = loadedProjects ?? []
  // The parent's project is offered even before the list has loaded.
  const projects: (Named & { publicSince?: string | null })[] =
    parent?.project && !knownProjects.some(({ id }) => id === parent.project?.id) ? [parent.project, ...knownProjects] : knownProjects
  const knownLabels = useQuery(labelsQuery).data ?? []
  const statuses = useQuery(statusesQuery).data ?? []

  const [title, setTitle] = useState('')
  const [description, setDescription] = useState('')
  const descriptionField = useRef<HTMLTextAreaElement>(null)
  const [pickedTeam, setPickedTeam] = useState<string>()
  const [pickedStatusId, setPickedStatusId] = useState(initialStatusId)
  const [priority, setPriority] = useState<IssuePriority>('none')
  const [assigneeId, setAssigneeId] = useState(NONE)
  const [projectId, setProjectId] = useState(parent?.project?.id ?? NONE)
  const [labels, setLabels] = useState<Named[]>([])

  const statusId = pickedStatusId ?? statuses.find((status) => status.category === 'todo')?.id
  // Unless one was picked: the page's team, else one of the project's own, else the first the user is in.
  const projectTeam = project && teams.find((team) => project.teams.some((own) => own.id === team.id))
  // Someone who is not in the parent's team files it with their own.
  const parentTeam = teams.find((team) => team.id === parent?.teamId)
  const teamId = pickedTeam ?? initialTeamId ?? parentTeam?.id ?? projectTeam?.id ?? teams[0]?.id
  const chosenProject = project ?? projects.find((candidate) => candidate.id === projectId)
  const trimmed = title.trim()
  // Until the list has loaded, nobody can be told whether the parent's project is public.
  const isProjectKnown = !chosenProject || project !== undefined || loadedProjects !== undefined
  const canSubmit = trimmed !== '' && teamId !== undefined && isProjectKnown && !createIssue.isPending
  // Labels just created are shown before the label list refetches.
  const allLabels = [...knownLabels, ...labels.filter((label) => !knownLabels.some((known) => known.id === label.id))]

  function submit(event?: FormEvent) {
    event?.preventDefault()
    if (!canSubmit) return
    const assignee = members.find((member) => member.id === assigneeId)
    createIssue.mutate(
      {
        teamId,
        title: trimmed,
        description,
        statusId,
        priority,
        assignee: assignee ? { id: assignee.id, name: assignee.name } : null,
        project: chosenProject ? { id: chosenProject.id, name: chosenProject.name } : null,
        labels,
        parent: parent && { key: parent.key, title: parent.title, status: parent.status },
      },
      {
        onSuccess: (issue) => {
          onDone()
          if (!parent) void navigate({ to: '/issues/$issueKey', params: { issueKey: issue.key } })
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

  const labelsField = (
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
  )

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
        ref={descriptionField}
        label="Description"
        placeholder="Add a description"
        rows={3}
        value={description}
        onChange={(event) => setDescription(event.target.value)}
      />
      <MentionMenu field={descriptionField} members={members} />
      <div className={styles.pair}>
        <Select
          label="Team"
          value={teamId ?? ''}
          placeholder={hasNoTeam ? 'No team yet' : teamsFailed ? 'Not loaded' : 'Loading teams'}
          disabled={hasNoTeam}
          onValueChange={setPickedTeam}
          options={teams.map((team) => ({ value: team.id, label: team.name }))}
        />
        <Select
          label="Status"
          value={statusId ?? ''}
          onValueChange={setPickedStatusId}
          options={statusOptions(statuses)}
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
            icon: <PriorityGlyph priority={value} />,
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
      {project ? (
        labelsField
      ) : (
        <div className={styles.pair}>
          <Select
            label="Project"
            value={projectId}
            onValueChange={setProjectId}
            options={[
              { value: NONE, label: 'No project' },
              ...projects.map(({ id, name, publicSince }) => ({
                value: id,
                label: name,
                icon: <Icon icon={publicSince ? Globe02Icon : Folder01Icon} size={16} />,
              })),
            ]}
          />
          {labelsField}
        </div>
      )}
      {(hasNoTeam || teamsFailed) && (
        <p role={hasNoTeam ? 'status' : 'alert'} className={styles.note}>
          {hasNoTeam
            ? 'An issue belongs to a team, and you are not in one yet. Join or create one from the sidebar first.'
            : 'Your teams could not be loaded.'}{' '}
          {teamsFailed && (
            <button type="button" onClick={() => void allTeams.refetch()}>
              Try again
            </button>
          )}
        </p>
      )}
      {chosenProject?.publicSince && (
        <p className={styles.note}>{chosenProject.name} is public, so anyone on the internet will be able to read this issue.</p>
      )}
      <div className={styles.footer}>
        {createIssue.isError && (
          <p role="alert" className={styles.error}>
            The issue could not be created. Try again.
          </p>
        )}
        <Button type="button" variant="ghost" size="sm" onClick={onDone}>
          Cancel
        </Button>
        <Button type="submit" size="sm" data-primary="" disabled={!canSubmit} loading={createIssue.isPending}>
          Create issue
        </Button>
      </div>
    </form>
  )
}
