import { Folder01Icon, Globe02Icon, Tag01Icon, UserGroupIcon, UserIcon } from '@hugeicons/core-free-icons'
import { useNavigate } from '@tanstack/react-router'
import { useEffect, useLayoutEffect, useRef, useState, type ComponentProps, type RefObject, type KeyboardEvent, type ReactNode } from 'react'
import { RichText, type RichTextHandle } from '@/components/markdown/rich-text'
import { TeamIcon } from '@/components/teams/team-icon'
import { Avatar } from '@/components/ui/avatar/avatar'
import { Button } from '@/components/ui/button/button'
import { Checkbox } from '@/components/ui/checkbox/checkbox'
import { Dialog, DialogContent } from '@/components/ui/dialog/dialog'
import { Keycaps } from '@/components/ui/keys'
import { Icon } from '@/components/ui/lib/icons'
import { MenuCreateField, MultiMenu, NONE, PickMenu } from '@/components/ui/option-menu'
import { Tooltip } from '@/components/ui/tooltip/tooltip'
import { type Project, messageOf } from '@/lib/api/client'
import { hasDraft } from '@/lib/has-draft'
import { useIsGuest, useViewer } from '@/lib/session'
import { newIssueId, useCreateIssue, useCreateLabel, useLabels, usePeopleOf, useProjects, useStatuses, useSyncStatus, useTeams, useUpdateListedIssue } from '@/lib/sync'
import { showFailure, showNote } from '@/lib/toasts'
import type { Issue, IssuePriority } from '@/lib/types'
import { useChangeIssues } from './change-issues'
import styles from './create-issue-dialog.module.css'
import { PRIORITY_LABEL, PriorityGlyph, StatusGlyph } from './issue-meta'
import { type NewDraft, type RefusedIssue, changesTo, isWriting, newIssues } from './new-issues'
import { peopleOptions, priorityOptions, projectOptions, statusOptions } from './issue-pickers'

const NO_TEXT = { title: '', description: '' }
/** What was typed but not created yet, by who typed it and the parent issue, if any. Files belong to the id that the issue is going to have. */
const drafts = new Map<string, typeof NO_TEXT & { id: string }>()
/** Where they are being written, by the same key. */
const editors = new Map<string, RefObject<RichTextHandle | null>>()

/** The "New issue" dialog. Opens the new issue at once, unless Shift is held. If the issue is refused later, `RefusedIssueDialog` brings back what was typed. */
export function CreateIssueDialog({
  open,
  onOpenChange,
  statusId,
  initialTeamId,
  project,
  parent,
  refused,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  initialTeamId?: string
  /** Presets the status, for a group's "+" button. */
  statusId?: string
  /** Starts with this project chosen. */
  project?: Project
  /** Makes it a sub-issue of this one, starting in the same team and project. */
  parent?: Issue
  /** Starts with this one again, and says why it was refused. */
  refused?: RefusedIssue
}) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        title={parent ? 'New sub-issue' : 'New issue'}
        description={parent && `Part of ${parent.key}: ${parent.title}`}
        className={styles.dialog}
      >
        {/* Mounted only while open, so every opening starts from fresh state, except for the draft. */}
        {open && (
          <CreateIssueForm
            key={refused?.draft.id}
            initialTeamId={initialTeamId}
            initialStatusId={statusId}
            project={project}
            parent={parent}
            refused={refused}
            onDone={() => onOpenChange(false)}
          />
        )}
      </DialogContent>
    </Dialog>
  )
}

/** Opens the menu for one property. Shows its value, or quietly its name while it has none. */
function Chip({
  label,
  value,
  placeholder,
  icon,
  ...props
}: { label: string; value?: string; placeholder?: string; icon: ReactNode } & ComponentProps<'button'>) {
  return (
    <button
      type="button"
      {...props}
      className={styles.chip}
      data-unset={value === undefined || undefined}
      aria-label={`${label}: ${value ?? placeholder ?? 'none'}`}
    >
      {icon}
      <span className={styles.value}>{value ?? placeholder ?? label}</span>
    </button>
  )
}

function CreateIssueForm({
  initialStatusId,
  initialTeamId,
  project,
  parent,
  refused,
  onDone,
}: {
  initialTeamId?: string
  initialStatusId?: string
  project?: Project
  parent?: Issue
  refused?: RefusedIssue
  onDone: () => void
}) {
  const createIssue = useCreateIssue()
  const { rememberFinal } = useChangeIssues()
  const updateIssue = useUpdateListedIssue({ isSilent: true })
  const createLabel = useCreateLabel()
  const navigate = useNavigate()
  const allTeams = useTeams()
  const { state, retry } = useSyncStatus()
  const teams = (allTeams ?? []).filter((team) => team.joined || team.id === initialTeamId)
  const hasNoTeam = allTeams !== undefined && teams.length === 0
  const teamsFailed = !allTeams && state === 'failed'
  const isGuest = useIsGuest()
  const projects = useProjects() ?? []
  const allLabels = useLabels() ?? []
  const statuses = useStatuses() ?? []

  const written = refused?.draft
  const viewer = useViewer()
  const draftKey = `${viewer} ${parent?.id ?? ''}`
  // The same until it is created, so that sending it again never makes a second one.
  const [id, setId] = useState(() => written?.id ?? drafts.get(draftKey)?.id ?? newIssueId())
  const [error, setError] = useState(refused?.error ?? null)
  const isSending = useRef(false)
  const [isWaiting, setWaiting] = useState(false)
  /** Someone wants to go on to the description, which may still have to be loaded. */
  const [goesOn, setGoesOn] = useState(false)
  const [start, setStart] = useState(written ? { title: written.title, description: written.description ?? '' } : (drafts.get(draftKey) ?? NO_TEXT))
  const [title, setTitle] = useState(start.title)
  const [pickedTeam, setPickedTeam] = useState(written?.teamId)
  const [pickedStatusId, setPickedStatusId] = useState(written?.statusId ?? initialStatusId)
  const [priority, setPriority] = useState<IssuePriority>(written?.priority ?? 'none')
  const [assigneeId, setAssigneeId] = useState(written?.assignee?.id ?? NONE)
  const [projectId, setProjectId] = useState((written ? written.project : (project ?? parent?.project))?.id ?? NONE)
  const [labelIds, setLabelIds] = useState(written?.labels?.map((label) => label.id) ?? [])
  const [createMore, setCreateMore] = useState(false)
  const [createdCount, setCreatedCount] = useState(0)

  const titleField = useRef<HTMLInputElement>(null)
  const editor = useRef<RichTextHandle>(null)
  useEffect(() => titleField.current?.focus(), [createdCount])
  useEffect(() => {
    if (refused) return
    isWriting.set(true)
    return () => isWriting.set(false)
  }, [refused])

  // Unless one was picked: the page's team, else one of the project's own, else the first the user is in.
  const projectTeam = project && teams.find((team) => project.teams.some((own) => own.id === team.id))
  // Someone who is not in the parent's team files it with their own.
  const parentTeam = teams.find((team) => team.id === parent?.teamId)
  const teamId = pickedTeam ?? initialTeamId ?? parentTeam?.id ?? projectTeam?.id ?? teams[0]?.id
  const team = teams.find((candidate) => candidate.id === teamId)
  // Those who see the team. Whoever does not is no longer assigned once another team is picked.
  const members = usePeopleOf(teamId ? [teamId] : []) ?? []
  const assignee = members.find((member) => member.id === assigneeId)
  const chosenProject = projects.find((candidate) => candidate.id === projectId)
  const status = statuses.find((one) => (pickedStatusId ? one.id === pickedStatusId : one.category === 'todo'))
  const labels = allLabels.filter((label) => labelIds.includes(label.id))
  const trimmed = title.trim()
  const canSubmit = trimmed !== '' && teamId !== undefined

  const readDescription = () => editor.current?.markdown() ?? start.description

  const isCreated = useRef(false)
  const keepDraft = useRef(() => {})
  useLayoutEffect(() => {
    keepDraft.current = () => {
      if (refused || isCreated.current) return
      const draft = { title, description: readDescription(), id }
      drafts.set(draftKey, draft)
      const written = editor.current
      if (!written?.hasUploads()) return
      void written.arrivals().then((added) => {
        const kept = drafts.get(draftKey)
        const reopened = editors.get(draftKey)?.current
        if (!added || kept?.id !== id) return
        if (reopened) reopened.append(added)
        else drafts.set(draftKey, { ...kept, description: kept === draft ? written.markdown() : `${kept.description}\n\n${added}` })
      })
    }
  })
  // While the editor is still there.
  useLayoutEffect(() => {
    if (!refused) editors.set(draftKey, editor)
    return () => keepDraft.current()
  }, [draftKey, refused])

  // A sub-issue shows on the page of its parent.
  const canOpen = !parent && !createMore

  async function submit(staysHere: boolean) {
    if (!canSubmit || isSending.current) return
    if (editor.current?.hasFailures()) return showFailure('A file could not be uploaded. Try it again or take it out of the text first.')
    isSending.current = true
    if (editor.current?.hasUploads()) {
      setWaiting(true)
      const haveArrived = await editor.current.uploaded()
      setWaiting(false)
      // Closed by now, or something is missing that was meant to be there.
      isSending.current = false
      // With what was changed in the meantime.
      if (haveArrived && editor.current) void latestSubmit.current(staysHere)
      return
    }
    const description = readDescription()
    const opens = canOpen && !staysHere && !hasDraft()
    const draft: NewDraft = {
      id,
      teamId,
      title: trimmed,
      description,
      statusId: status?.id,
      priority,
      assignee: assignee ? { id: assignee.id, name: assignee.name } : null,
      // Not asked for here, but may have been set on its page before it was refused.
      deadline: written?.deadline,
      project: chosenProject ? { id: chosenProject.id, name: chosenProject.name } : null,
      labels,
      parent: parent && { id: parent.id, key: parent.key, title: parent.title, status: parent.status },
    }
    const refusal = await newIssues.send({ draft, viewer }, (sent) => create(sent, opens))
    isSending.current = false
    if (refusal) return setError(refusal)
    if (!refused) drafts.delete(draftKey)
    isCreated.current = !createMore
    if (!createMore) onDone()
    if (opens) void navigate({ to: '/issues/$issueKey', params: { issueKey: id } })
    if (!createMore) return
    setStart(NO_TEXT)
    setGoesOn(false)
    setTitle('')
    setId(newIssueId())
    setCreatedCount((count) => count + 1)
  }

  const latestSubmit = useRef(submit)
  useEffect(() => {
    latestSubmit.current = submit
  })

  /** Nobody waits for this: by the time it is done, the dialog is closed or has the next issue in it. */
  async function create(draft: NewDraft, opens: boolean) {
    const created = createIssue.mutateAsync(draft)
    created.catch(rememberFinal('Creating an issue cannot be undone. Delete it on its page instead.'))
    const issue = await created
    if (!opens) {
      showNote(`${issue.key} created.`, {
        label: 'Open',
        run: () => {
          if (!refused) onDone()
          void navigate({ to: '/issues/$issueKey', params: { issueKey: issue.key } })
        },
      })
    }
    // The first attempt can have been saved without an answer. Then this one changed nothing.
    const patch = refused && changesTo(issue, draft)
    if (patch) {
      updateIssue
        .mutateAsync({ id: draft.id, patch })
        .catch((refusal) => showFailure(`${issue.key} was created, but not with your last changes. ${messageOf(refusal, 'Try again.')}`))
    }
  }

  function onKeyDown(event: KeyboardEvent) {
    if (event.key !== 'Enter' || event.nativeEvent.isComposing) return
    if (event.metaKey || event.ctrlKey) void submit(event.shiftKey)
    else if (event.target === titleField.current) {
      if (editor.current) editor.current.focus()
      else setGoesOn(true)
    } else return
    event.preventDefault()
  }

  const createButton = (
    <Button
      type="submit"
      size="sm"
      data-primary=""
      className={styles.submit}
      disabled={!canSubmit}
      loading={isWaiting}
      onClick={(event) => {
        event.preventDefault()
        void submit(event.shiftKey)
      }}
    >
      Create issue
      <Keycaps keys="mod+enter" />
    </Button>
  )

  return (
    <form onKeyDownCapture={onKeyDown}>
      <input
        ref={titleField}
        className={styles.title}
        aria-label="Title"
        placeholder="Issue title"
        required
        autoComplete="off"
        enterKeyHint="next"
        value={title}
        onChange={(event) => {
          setTitle(event.target.value)
          setError(null)
        }}
      />
      <RichText
        key={id}
        ref={editor}
        className={styles.description}
        label="Description"
        placeholder="Add a description…"
        initial={start.description}
        autoFocus={goesOn}
        members={members}
        issueId={id}
        onChange={() => setError(null)}
      />
      {/* The key closes a menu that was open when an issue was created, which would keep focus from the title. */}
      <div key={createdCount} className={styles.chips}>
        <PickMenu
          label="Team"
          options={teams.map((one) => ({ value: one.id, label: one.name, icon: <TeamIcon team={one} /> }))}
          value={teamId ?? ''}
          onChange={setPickedTeam}
          trigger={
            <Chip
              label="Team"
              value={team?.name}
              placeholder={hasNoTeam ? 'No team yet' : teamsFailed ? 'Not loaded' : 'Loading teams'}
              icon={team ? <TeamIcon team={team} /> : <Icon icon={UserGroupIcon} />}
              disabled={teams.length === 0}
            />
          }
        />
        <PickMenu
          label="Status"
          numbersFrom={1}
          options={statusOptions(statuses)}
          value={status?.id ?? ''}
          onChange={setPickedStatusId}
          trigger={<Chip label="Status" value={status?.name} icon={<StatusGlyph status={status?.category ?? 'todo'} />} />}
        />
        <PickMenu
          label="Priority"
          numbersFrom={0}
          options={priorityOptions()}
          value={priority}
          onChange={(value) => setPriority(value as IssuePriority)}
          trigger={
            <Chip
              label="Priority"
              value={priority === 'none' ? undefined : PRIORITY_LABEL[priority]}
              icon={<PriorityGlyph priority={priority} />}
            />
          }
        />
        <PickMenu
          label="Assignee"
          numbersFrom={0}
          options={peopleOptions(members)}
          value={assignee?.id ?? NONE}
          onChange={setAssigneeId}
          trigger={
            <Chip
              label="Assignee"
              value={assignee?.name}
              icon={assignee ? <Avatar name={assignee.name} size="sm" className={styles.avatar} /> : <Icon icon={UserIcon} />}
            />
          }
        />
        <PickMenu
          label="Project"
          options={projectOptions(projects, team, projectId)}
          value={projectId}
          onChange={setProjectId}
          trigger={
            <Chip
              label="Project"
              value={chosenProject?.name}
              icon={<Icon icon={chosenProject?.publicSince ? Globe02Icon : Folder01Icon} />}
            />
          }
        />
        <MultiMenu
          label="Labels"
          options={allLabels.map((label) => ({ value: label.id, label: label.name }))}
          value={labelIds}
          onChange={setLabelIds}
          empty="No labels yet"
          footer={
            !isGuest && <MenuCreateField
              placeholder="New label"
              pending={createLabel.isPending}
              error={createLabel.error}
              onCreate={(name) =>
                createLabel.mutate(name, { onSuccess: (label) => setLabelIds((current) => [...current, label.id]) })
              }
            />
          }
          trigger={
            <Chip
              label="Labels"
              value={labels.length > 0 ? labels.map((label) => label.name).join(', ') : undefined}
              icon={<Icon icon={Tag01Icon} />}
            />
          }
        />
      </div>
      {(hasNoTeam || teamsFailed) && (
        <p role={hasNoTeam ? 'status' : 'alert'} className={styles.note}>
          {hasNoTeam
            ? `An issue belongs to a team, and you are not in one yet. ${isGuest ? 'Ask someone to add you to one' : 'Join or create one from the sidebar first'}.`
            : 'Your teams could not be loaded.'}{' '}
          {teamsFailed && (
            <button type="button" onClick={retry}>
              Try again
            </button>
          )}
        </p>
      )}
      {chosenProject?.publicSince && (
        <p className={styles.note}>{chosenProject.name} is public, so anyone on the internet will be able to read this issue.</p>
      )}
      {error && (
        <p role="alert" className={styles.error}>
          The issue could not be created. {messageOf(error, 'Try again.')}
        </p>
      )}
      <div className={styles.footer}>
        {!refused && <Checkbox label="Create more" checked={createMore} onCheckedChange={(checked) => setCreateMore(checked === true)} />}
        {canOpen ? <Tooltip content="Hold Shift to stay on this page">{createButton}</Tooltip> : createButton}
      </div>
    </form>
  )
}
