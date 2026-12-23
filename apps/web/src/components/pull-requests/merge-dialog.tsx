import { useState, type FormEvent } from 'react'
import { Button } from '@/components/ui/button/button'
import { Dialog, DialogContent } from '@/components/ui/dialog/dialog'
import formStyles from '@/components/ui/form-dialog.module.css'
import { Input } from '@/components/ui/input/input'
import { Select } from '@/components/ui/select/select'
import { Textarea } from '@/components/ui/textarea/textarea'
import type { MergeMethod, PullRequest } from '@/lib/api/pull-requests'
import styles from './merge-dialog.module.css'
import { AccountChanged } from './acting-as'
import { type PullActions, useShownAccount } from './use-pull'

const METHOD_LABEL: Record<MergeMethod, string> = {
  merge: 'Merge commit',
  squash: 'Squash into one commit',
  rebase: 'Rebase, without a merge commit',
  queue: 'Merge queue',
}

export type MergeKind = 'merge' | 'enable_auto_merge'

/** Asks before merging: how, with what message, as whom, and which commit. */
export function MergeDialog({
  kind,
  pull,
  actions,
  onClose,
}: {
  kind: MergeKind | null
  pull: PullRequest
  actions: PullActions
  onClose: () => void
}) {
  return (
    <Dialog open={kind !== null} onOpenChange={(open) => !open && onClose()}>
      <DialogContent
        className={formStyles.dialog}
        title={kind === 'enable_auto_merge' ? 'Merge when ready' : 'Merge pull request'}
        description={`${pull.repository.name}#${pull.number} into ${pull.targetBranch}`}
      >
        {kind && <MergeForm kind={kind} pull={pull} actions={actions} onClose={onClose} />}
      </DialogContent>
    </Dialog>
  )
}

function MergeForm({ kind, pull, actions, onClose }: { kind: MergeKind; pull: PullRequest; actions: PullActions; onClose: () => void }) {
  const methods = actions.abilities?.mergeMethods ?? []
  const [method, setMethod] = useState<MergeMethod | undefined>(methods[0]?.method)
  const usual = methods.find((one) => one.method === method)
  /** Null until edited: then the host writes its usual message. */
  const [title, setTitle] = useState<string | null>(null)
  const [message, setMessage] = useState<string | null>(null)
  const { account, changedTo } = useShownAccount(actions.acting?.account)
  const host = pull.integration.name
  const hasText = method === 'merge' || method === 'squash'

  function submit(event: FormEvent) {
    event.preventDefault()
    if (!method || !account || changedTo || actions.isBusy) return
    const text = hasText ? { ...(title?.trim() ? { title: title.trim() } : {}), ...(message === null ? {} : { message }) } : {}
    // The page behind shows how it went, good or bad.
    onClose()
    void actions.run({ kind, method, ...text }, account)
  }

  if (!method) {
    return <p className={styles.note}>{host} does not say how pull requests may be merged in this repository. Merge it there instead.</p>
  }
  return (
    <form onSubmit={submit} className={formStyles.form}>
      {kind === 'enable_auto_merge' && (
        <p className={styles.note}>
          {host} merges it as soon as everything it requires is met. That includes commits pushed later by people who can write to this
          repository, without asking you again.
        </p>
      )}
      {methods.length > 1 && (
        <Select
          label="How"
          value={method}
          onValueChange={(value) => {
            setMethod(value as MergeMethod)
            setTitle(null)
            setMessage(null)
          }}
          options={methods.map((one) => ({ value: one.method, label: METHOD_LABEL[one.method] }))}
        />
      )}
      {method === 'queue' && (
        <p className={styles.note}>
          This repository uses a merge queue. {host} tests it together with the others and merges it when it is its turn.
        </p>
      )}
      {hasText && (
        <>
          <Input
            label="Commit title"
            value={title ?? usual?.title ?? ''}
            placeholder={`Written by ${host}`}
            maxLength={500}
            onChange={(event) => setTitle(event.target.value)}
          />
          <Textarea
            label="Commit message"
            rows={4}
            value={message ?? usual?.message ?? ''}
            placeholder={usual?.message ? '' : `Written by ${host}`}
            onChange={(event) => setMessage(event.target.value)}
          />
        </>
      )}
      <dl className={styles.facts}>
        <div>
          <dt>As</dt>
          <dd>{account?.name}</dd>
        </div>
        <div>
          <dt>Commit</dt>
          <dd>
            <code>{actions.seenSha.slice(0, 7)}</code>
          </dd>
        </div>
        {pull.issues.length > 0 && (
          <div>
            <dt>Issues</dt>
            <dd>{pull.issues.map(({ key }) => key).join(', ')}. Their status does not change.</dd>
          </div>
        )}
      </dl>
      <AccountChanged from={account} to={changedTo} />
      <div className={formStyles.footer}>
        <Button type="button" variant="ghost" size="sm" onClick={onClose}>
          Cancel
        </Button>
        <Button type="submit" size="sm" data-primary="" disabled={!account || changedTo !== null || actions.isBusy || actions.hasNewCommits}>
          {kind === 'enable_auto_merge' ? 'Merge when ready' : method === 'queue' ? 'Add to queue' : 'Merge'}
        </Button>
      </div>
    </form>
  )
}
