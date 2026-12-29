import { useState, type FormEvent } from 'react'
import { Button } from '@/components/ui/button/button'
import { Dialog, DialogContent } from '@/components/ui/dialog/dialog'
import formStyles from '@/components/ui/form-dialog.module.css'
import { Input } from '@/components/ui/input/input'
import { Select } from '@/components/ui/select/select'
import { Textarea } from '@/components/ui/textarea/textarea'
import { useDefaultStatus } from '@/hooks/use-default-status'
import type { MergeMethod, PullRequest, Stack } from '@/lib/api/pull-requests'
import styles from './merge-dialog.module.css'
import { AccountChanged } from './acting-as'
import type { PullActions } from './use-pull'

const METHOD_LABEL: Record<MergeMethod, string> = {
  merge: 'Merge commit',
  squash: 'Squash into one commit',
  rebase: 'Rebase, without a merge commit',
  queue: 'Merge queue',
}

export type MergeKind = 'merge' | 'enable_auto_merge'

/** Whether both would merge the same commits into the same branch. How ready they are may differ. */
const isSameStack = (one: Stack | null, other: Stack | null) => {
  const key = (stack: Stack | null) => JSON.stringify(stack && [stack.base, stack.below.map(({ number, headSha }) => [number, headSha])])
  return key(one) === key(other)
}

/** Asks before merging: how, with what message, as whom, and which commits, including those of a stack. */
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
  const stack = actions.abilities?.stack
  return (
    <Dialog open={kind !== null} onOpenChange={(open) => !open && onClose()}>
      <DialogContent
        className={formStyles.dialog}
        title={kind === 'enable_auto_merge' ? 'Merge when ready' : stack ? 'Merge stacked pull requests' : 'Merge pull request'}
        description={`${pull.repository.name}#${pull.number} ${stack ? ` and ${stack.below.length} below it` : ''} into ${stack?.base ?? pull.targetBranch}`}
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
  const host = pull.integration.name
  const current = actions.abilities?.stack ?? null
  /** Held still while someone reads it. A newer one has to be looked at first. */
  const [stack, setStack] = useState(current)
  const hasChanged = !isSameStack(stack, current)
  const count = stack ? stack.below.length + 1 : 1
  // GitHub does not say which of several commits a message would go to, so it writes them all itself.
  const hasText = !stack && (method === 'merge' || method === 'squash')

  const done = useDefaultStatus('done')
  const closing = pull.issues.filter(({ closes }) => closes)
  // Those below in the stack can close them.
  const others = stack ? [] : pull.issues.filter(({ closes }) => !closes)
  const keysOf = (issues: typeof pull.issues) => issues.map(({ key }) => key).join(', ')

  function submit(event: FormEvent) {
    event.preventDefault()
    if (!method || actions.isBusy || hasChanged) return
    const text = hasText ? { ...(title?.trim() ? { title: title.trim() } : {}), ...(message === null ? {} : { message }) } : {}
    // The page behind shows how it went, good or bad.
    onClose()
    const shown = stack ? { stack: { base: stack.base, below: stack.below.map(({ number, headSha }) => ({ number, headSha })) } } : {}
    void actions.run({ kind, method, ...text, ...shown })
  }

  if (!method) {
    return <p className={styles.note}>{host} does not say how pull requests may be merged in this repository. Merge it there instead.</p>
  }
  return (
    <form onSubmit={submit} className={formStyles.form}>
      {kind === 'enable_auto_merge' && (
        <p className={styles.note}>
          {stack
            ? `${host} merges all ${count} together as soon as everything it requires is met for each. That includes commits pushed later to any of them`
            : `${host} merges it as soon as everything it requires is met. That includes commits pushed later`}{' '}
          by people who can write to this repository, without asking you again.
        </p>
      )}
      {stack && (
        <section className={styles.stack} aria-label="What is merged">
          <p>
            {host} merges a stack from the bottom up, so these {count} go into <strong>{stack.base}</strong> together:
          </p>
          <ol>
            <li>
              <span className={styles.layer}>
                #{pull.number} {pull.title}
              </span>
              <code>{actions.seenSha.slice(0, 7)}</code>
              <small>This one</small>
            </li>
            {stack.below.map((layer) => (
              <li key={layer.number}>
                {layer.url ? (
                  <a className={styles.layer} href={layer.url} target="_blank" rel="noreferrer" title={`Open at ${host}`}>
                    #{layer.number} {layer.title}
                  </a>
                ) : (
                  <span className={styles.layer}>
                    #{layer.number} {layer.title}
                  </span>
                )}
                <code>{layer.headSha.slice(0, 7)}</code>
                {(layer.reason ?? layer.note) && <small data-waiting={layer.reason ? '' : undefined}>{layer.reason ?? layer.note}</small>}
              </li>
            ))}
          </ol>
          {kind === 'merge' && (
            <p>
              {host} only checks the commit of #{pull.number}. If someone pushes to one below just before the merge, that goes in too. If that matters, merge one at a time,
              starting from the bottom.
            </p>
          )}
        </section>
      )}
      {hasChanged && (
        <div role="alert" className={styles.changed}>
          <p>What would be merged has changed since you opened this.</p>
          <Button type="button" variant="secondary" size="sm" onClick={() => setStack(current)}>
            Show what it is now
          </Button>
        </div>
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
          <dd>{actions.account?.name}</dd>
        </div>
        {!stack && (
          <div>
            <dt>Commit</dt>
            <dd>
              <code>{actions.seenSha.slice(0, 7)}</code>
            </dd>
          </div>
        )}
        {closing.length + others.length > 0 && (
          <div>
            <dt>Issues</dt>
            <dd>
              {closing.length > 0 && <p>Moves {keysOf(closing)} to {done}.</p>}
              {others.length > 0 && <p>The status of {keysOf(others)} does not change.</p>}
            </dd>
          </div>
        )}
      </dl>
      <AccountChanged from={actions.account} to={actions.accountChangedTo} onAccept={actions.acceptAccount} />
      <div className={formStyles.footer}>
        <Button type="button" variant="ghost" size="sm" onClick={onClose}>
          Cancel
        </Button>
        <Button type="submit" size="sm" data-primary="" disabled={actions.isBusy || actions.hasNewCommits || hasChanged}>
          {kind === 'enable_auto_merge'
            ? 'Merge when ready'
            : method === 'queue'
              ? stack ? `Add all ${count} to queue` : 'Add to queue'
              : stack ? `Merge all ${count}` : 'Merge'}
        </Button>
      </div>
    </form>
  )
}
