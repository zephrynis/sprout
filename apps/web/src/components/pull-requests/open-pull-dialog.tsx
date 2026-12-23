import { useQuery } from '@tanstack/react-query'
import { useNavigate } from '@tanstack/react-router'
import { useRef, useState, type FormEvent } from 'react'
import { messageOf } from '@/components/settings/form-footer'
import { Toggle } from '@/components/settings/toggle'
import { Button } from '@/components/ui/button/button'
import { Dialog, DialogContent } from '@/components/ui/dialog/dialog'
import formStyles from '@/components/ui/form-dialog.module.css'
import { Input } from '@/components/ui/input/input'
import { Select } from '@/components/ui/select/select'
import { SkeletonBlock } from '@/components/ui/skeleton-block'
import { Textarea } from '@/components/ui/textarea/textarea'
import { ApiError } from '@/lib/api/client'
import { branchesQuery, shownRepositoriesQuery, useOpenPullRequest } from '@/lib/api/pull-requests'
import { randomId } from '@/lib/random-id'
import { AccountChanged } from './acting-as'
import { useShownAccount } from './use-pull'

/** Opens a pull request between two branches of a repository, as yourself. */
export function OpenPullDialog({
  open,
  onOpenChange,
  issue,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  /** Starts from an issue: its key goes in the title, and branches that mention it come first. */
  issue?: { key: string; title: string }
}) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        title="Open pull request"
        description="Compares two branches of one repository. It is opened with your own account."
        className={formStyles.dialog}
      >
        {open && <OpenPullForm issue={issue} onClose={() => onOpenChange(false)} />}
      </DialogContent>
    </Dialog>
  )
}

const LAST_REPOSITORY = 'sprout.pull-requests.repository'

function OpenPullForm({ issue, onClose }: { issue?: { key: string; title: string }; onClose: () => void }) {
  const repositories = useQuery(shownRepositoriesQuery)
  const [picked, setPicked] = useState(() => window.localStorage.getItem(LAST_REPOSITORY))
  const list = repositories.data ?? []
  const repository = list.find(({ id }) => id === picked) ?? list[0]
  if (repositories.isPending) return <SkeletonBlock label="Loading repositories" className="h-40" />
  if (!repository) return <p className="text-sm text-muted-foreground">No repositories are shown in this workspace yet.</p>
  return (
    <div className={formStyles.form}>
      <Select
        label="Repository"
        value={repository.id}
        onValueChange={(id) => {
          setPicked(id)
          window.localStorage.setItem(LAST_REPOSITORY, id)
        }}
        options={list.map(({ id, name }) => ({ value: id, label: name }))}
      />
      {/* Keyed so that branches never carry over from one repository to another. */}
      <BranchesForm key={repository.id} repositoryId={repository.id} issue={issue} onClose={onClose} />
    </div>
  )
}

function BranchesForm({ repositoryId, issue, onClose }: { repositoryId: string; issue?: { key: string; title: string }; onClose: () => void }) {
  const navigate = useNavigate()
  const list = useQuery(branchesQuery(repositoryId))
  const openPull = useOpenPullRequest()
  const { account, changedTo, accept } = useShownAccount(list.data?.account)
  const [source, setSource] = useState<string>()
  const [target, setTarget] = useState<string>()
  const [title, setTitle] = useState(issue ? `${issue.title} (${issue.key})` : '')
  const [description, setDescription] = useState('')
  const [draft, setDraft] = useState(false)
  // One id for this form: pressing again after losing the connection cannot open a second one.
  const requestId = useRef(randomId())

  if (list.isPending) return <SkeletonBlock label="Loading branches" className="h-40" />
  if (list.isError) {
    return (
      <p role="alert" className="text-sm text-destructive">
        {messageOf(list.error, 'The branches could not be loaded.')}
      </p>
    )
  }
  const { branches, defaultBranch, truncated } = list.data
  const mentions = (branch: string) => issue !== undefined && new RegExp(`(^|[^a-z0-9])${issue.key}([^a-z0-9]|$)`, 'i').test(branch)
  const into = target ?? defaultBranch ?? branches[0]
  const sources = branches.filter((branch) => branch !== into).sort((a, b) => Number(mentions(b)) - Number(mentions(a)) || a.localeCompare(b))
  const from = source ?? sources.find(mentions)
  const canSubmit = Boolean(from && into && from !== into && title.trim()) && account !== null && !changedTo && !openPull.isPending

  function submit(event: FormEvent) {
    event.preventDefault()
    if (!canSubmit || !account) return
    openPull.mutate(
      { requestId: requestId.current, connectionId: account.connectionId, repositoryId, title: title.trim(), description, source: from!, target: into!, draft },
      {
        onSuccess: ({ id }) => {
          onClose()
          if (id) void navigate({ to: '/pull-requests/$pullRequestId', params: { pullRequestId: id } })
        },
        onError: (error) => {
          if (!(error instanceof ApiError)) return
          requestId.current = randomId()
          // Shows which account it is now.
          if (error.code === 'account_changed') void list.refetch()
        },
      },
    )
  }

  return (
    <form onSubmit={submit} className={formStyles.form}>
      <div className={formStyles.pair}>
        <Select label="From" value={from ?? ''} placeholder="Choose a branch" onValueChange={setSource} options={sources.map((branch) => ({ value: branch, label: branch }))} />
        <Select label="Into" value={into ?? ''} onValueChange={setTarget} options={branches.map((branch) => ({ value: branch, label: branch }))} />
      </div>
      {truncated && <p className="text-sm text-muted-foreground">Only the first {branches.length} branches are listed.</p>}
      <Input label="Title" value={title} maxLength={250} onChange={(event) => setTitle(event.target.value)} />
      <Textarea label="Description" rows={4} placeholder="What changes, and why. Markdown works." value={description} onChange={(event) => setDescription(event.target.value)} />
      <Toggle label="Draft" description="Not ready for review yet." checked={draft} onChange={setDraft} />
      {account && <p className="text-sm text-muted-foreground">It is opened as {account.name}.</p>}
      <AccountChanged from={account} to={changedTo} onAccept={accept} />
      {!changedTo && openPull.isError && (
        <p role="alert" className="text-sm text-destructive">
          {openPull.error instanceof ApiError ? openPull.error.message : 'It could not be opened. Try again.'}
        </p>
      )}
      <div className={formStyles.footer}>
        <Button type="button" variant="ghost" size="sm" onClick={onClose}>
          Cancel
        </Button>
        <Button type="submit" size="sm" data-primary="" disabled={!canSubmit} loading={openPull.isPending}>
          Open pull request
        </Button>
      </div>
    </form>
  )
}
