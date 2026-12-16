import { useQuery } from '@tanstack/react-query'
import { useNavigate } from '@tanstack/react-router'
import { useState, type FormEvent, type KeyboardEvent } from 'react'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog'
import type { IssueDraft } from '@/lib/api/client'
import { teamsQuery, useCreateIssue } from '@/lib/api/queries'
import { useUI } from '@/stores/ui'
import {
  AssigneePicker,
  LabelsPicker,
  PriorityPicker,
  ProjectPicker,
  StatusPicker,
  TeamPicker,
} from './property-pickers'

/** The app-wide "New issue" dialog. Open it with `useUI().openCreateIssue()`. */
export function CreateIssueDialog() {
  const defaults = useUI((state) => state.createIssue)
  const close = useUI((state) => state.closeCreateIssue)

  return (
    <Dialog open={defaults !== null} onOpenChange={(open) => !open && close()}>
      <DialogContent className="top-1/4 translate-y-0 gap-0 p-0 sm:max-w-2xl">
        <DialogTitle className="px-4 pt-4 text-sm font-medium">New issue</DialogTitle>
        <DialogDescription className="sr-only">
          Give the issue a title, then choose its team, status, priority, assignee, labels and project.
        </DialogDescription>
        {/* Mounted only while open, so every opening starts from fresh state. */}
        {defaults && <CreateIssueForm defaults={defaults} onDone={close} />}
      </DialogContent>
    </Dialog>
  )
}

function CreateIssueForm({
  defaults,
  onDone,
}: {
  defaults: Partial<IssueDraft>
  onDone: () => void
}) {
  const teams = (useQuery(teamsQuery).data ?? []).filter((team) => team.joined)
  const createIssue = useCreateIssue()
  const navigate = useNavigate()
  const [draft, setDraft] = useState<Required<Omit<IssueDraft, 'teamId'>> & { teamId?: string }>({
    title: '',
    description: '',
    status: 'todo',
    priority: 'none',
    assignee: null,
    project: null,
    labels: [],
    // Drop undefined entries so a caller passing `{ status: undefined }` keeps the default above.
    ...Object.fromEntries(Object.entries(defaults).filter(([, value]) => value !== undefined)),
  })
  const set = (patch: Partial<IssueDraft>) => setDraft((current) => ({ ...current, ...patch }))

  // Default to the first team once teams have loaded, unless one was passed in or picked.
  const teamId = draft.teamId ?? teams[0]?.id
  const title = draft.title.trim()
  const canSubmit = title !== '' && teamId !== undefined && !createIssue.isPending

  function submit(event?: FormEvent) {
    event?.preventDefault()
    if (!canSubmit) return
    createIssue.mutate(
      { ...draft, teamId, title },
      {
        onSuccess: (issue) => {
          onDone()
          void navigate({ to: '/issues/$issueKey', params: { issueKey: issue.key } })
        },
      },
    )
  }

  function submitOnModEnter(event: KeyboardEvent) {
    if (event.key !== 'Enter' || !(event.metaKey || event.ctrlKey)) return
    // Enter in the title field also submits the form natively; without this the issue is created twice.
    event.preventDefault()
    submit()
  }

  return (
    <form onSubmit={submit} onKeyDown={submitOnModEnter} className="flex flex-col">
      <div className="flex flex-col gap-1 px-4 pt-2 pb-3">
        <input
          autoFocus
          value={draft.title}
          onChange={(event) => set({ title: event.target.value })}
          placeholder="Issue title"
          aria-label="Title"
          className="bg-transparent text-lg font-medium outline-none placeholder:text-muted-foreground/70"
        />
        <textarea
          value={draft.description}
          onChange={(event) => set({ description: event.target.value })}
          placeholder="Add a description"
          aria-label="Description"
          className="field-sizing-content max-h-64 min-h-20 resize-none bg-transparent text-sm outline-none placeholder:text-muted-foreground/70"
        />
      </div>
      <div className="flex flex-wrap items-center gap-1.5 px-4 pb-3">
        {teamId && <TeamPicker variant="chip" value={teamId} onChange={(id) => set({ teamId: id })} />}
        <StatusPicker variant="chip" value={draft.status} onChange={(status) => set({ status })} />
        <PriorityPicker
          variant="chip"
          value={draft.priority}
          onChange={(priority) => set({ priority })}
        />
        <AssigneePicker
          variant="chip"
          value={draft.assignee}
          onChange={(assignee) => set({ assignee })}
        />
        <LabelsPicker variant="chip" value={draft.labels} onChange={(labels) => set({ labels })} />
        <ProjectPicker variant="chip" value={draft.project} onChange={(project) => set({ project })} />
      </div>
      <div className="flex items-center justify-end gap-3 border-t px-4 py-3">
        {createIssue.isError && (
          <p role="alert" className="mr-auto text-sm text-destructive">
            The issue could not be created. Try again.
          </p>
        )}
        <Button type="submit" size="sm" disabled={!canSubmit}>
          {createIssue.isPending ? 'Creating…' : 'Create issue'}
        </Button>
      </div>
    </form>
  )
}
