import { CheckmarkCircle02Icon, Clock01Icon, GitMergeIcon } from '@hugeicons/core-free-icons'
import type { ReactNode } from 'react'
import { Button } from '@/components/ui/button/button'
import { Icon } from '@/components/ui/lib/icons'
import type { PullRequest } from '@/lib/api/pull-requests'
import { ago } from '@/lib/dates'
import styles from './merge-box.module.css'
import { CHECKS_LABEL, CheckGlyph, PullStateIcon, REVIEW_LABEL } from './pull-meta'
import type { PullActions } from './use-pull'

/** "ada", "ada and ben", "ada, ben and 2 others". */
function names(people: { name: string }[]) {
  const shown = people.slice(0, 2).map(({ name }) => name)
  const rest = people.length - shown.length
  return rest > 0 ? `${shown.join(', ')} and ${rest} ${rest === 1 ? 'other' : 'others'}` : shown.join(' and ')
}

export function reviewSummary(pull: Pick<PullRequest, 'reviewState' | 'reviewers'>) {
  const by = (state: string) => pull.reviewers.filter((reviewer) => reviewer.state === state)
  if (pull.reviewState === 'approved' && by('approved').length > 0) return `Approved by ${names(by('approved'))}`
  if (pull.reviewState === 'changes_requested' && by('changes_requested').length > 0) return `${names(by('changes_requested'))} asked for changes`
  if (pull.reviewState === 'pending' && by('pending').length > 0) return `Waiting for ${names(by('pending'))}`
  return REVIEW_LABEL[pull.reviewState]
}

function Line({ mark, children }: { mark: ReactNode; children: ReactNode }) {
  return (
    <li className={styles.line}>
      {mark}
      <span>{children}</span>
    </li>
  )
}

const REVIEW_MARK = { approved: 'passing', changes_requested: 'failing', pending: 'pending', none: 'skipped' } as const

/** Where it stands on the way to being merged, and the next step. */
export function MergeBox({
  pull,
  actions,
  onMerge,
}: {
  pull: PullRequest
  actions: PullActions
  onMerge: (kind: 'merge' | 'enable_auto_merge') => void
}) {
  const host = pull.integration.name
  if (pull.state === 'merged' || pull.state === 'closed') {
    const at = pull.mergedAt ?? pull.closedAt
    return (
      <section className={styles.box} aria-label="State">
        <ul className={styles.lines}>
          <Line mark={<PullStateIcon state={pull.state} />}>
            {pull.state === 'merged' ? 'Merged' : 'Closed without merging'} {at && ago(at)}
          </Line>
        </ul>
        {actions.can('reopen') && (
          <div className={styles.buttons}>
            <Button
              size="sm"
              variant="secondary"
              disabled={actions.isBusy}
              loading={actions.busyWith === 'reopen'}
              onClick={() => void actions.run({ kind: 'reopen' })}
            >
              Reopen
            </Button>
          </div>
        )}
      </section>
    )
  }

  const merge = actions.can('merge')
  const auto = actions.can('enable_auto_merge')
  const stopAuto = actions.can('disable_auto_merge')
  const update = actions.can('update_branch')
  const ready = pull.state === 'draft' ? actions.can('ready') : undefined
  const reason = actions.hasNewCommits ? 'New commits have arrived since you opened this. Look at them first.' : merge?.reason
  const stack = actions.abilities?.stack
  const isRebase = pull.integration.provider === 'gitlab'
  return (
    <section className={styles.box} aria-label="Merging">
      <ul className={styles.lines}>
        <Line mark={<CheckGlyph state={REVIEW_MARK[pull.reviewState]} />}>{reviewSummary(pull)}</Line>
        {pull.checksState !== 'none' && <Line mark={<CheckGlyph state={pull.checksState} />}>{CHECKS_LABEL[pull.checksState]}</Line>}
        {stack && (merge || auto) && (
          <Line mark={<Icon icon={GitMergeIcon} size={16} />}>
            Part of a stack: merging it also merges {names(stack.below.map(({ number }) => ({ name: `#${number}` })))} into {stack.base}.
          </Line>
        )}
        {pull.isMerging ? (
          <Line mark={<Icon icon={Clock01Icon} size={16} className={styles.waiting} />}>{host} is merging it…</Line>
        ) : pull.autoMerge ? (
          <Line mark={<Icon icon={GitMergeIcon} size={16} className={styles.waiting} />}>
            {host} will merge it by itself once everything it requires is met.
          </Line>
        ) : reason ? (
          <Line mark={<Icon icon={Clock01Icon} size={16} className={styles.waiting} />}>{reason}</Line>
        ) : (
          merge && (
            <Line mark={<Icon icon={CheckmarkCircle02Icon} size={16} className={styles.fine} />}>{host} lets you merge it as it is.</Line>
          )
        )}
      </ul>
      {!pull.isMerging && (merge || auto || stopAuto || update || ready) && (
        <div className={styles.buttons}>
          {ready && (
            <Button
              size="sm"
              variant="secondary"
              disabled={actions.isBusy || ready.reason !== null}
              loading={actions.busyWith === 'ready'}
              onClick={() => void actions.run({ kind: 'ready' })}
            >
              Ready for review
            </Button>
          )}
          {update && (
            <Button
              size="sm"
              variant="secondary"
              title={update.reason ?? (isRebase ? 'Rewrites the branch on top of its target.' : 'Merges the target branch into this one.')}
              disabled={actions.isBusy || update.reason !== null || actions.hasNewCommits}
              loading={actions.busyWith === 'update_branch'}
              onClick={() => void actions.run({ kind: 'update_branch' })}
            >
              {isRebase ? 'Rebase' : 'Update branch'}
            </Button>
          )}
          {pull.autoMerge
            ? stopAuto && (
                <Button
                  size="sm"
                  variant="secondary"
                  disabled={actions.isBusy || stopAuto.reason !== null}
                  loading={actions.busyWith === 'disable_auto_merge'}
                  onClick={() => void actions.run({ kind: 'disable_auto_merge' })}
                >
                  Do not merge by itself
                </Button>
              )
            : auto && (
                <Button
                  size="sm"
                  variant="secondary"
                  title={auto.reason ?? undefined}
                  disabled={actions.isBusy || auto.reason !== null || actions.hasNewCommits}
                  onClick={() => onMerge('enable_auto_merge')}
                >
                  Merge when ready
                </Button>
              )}
          {merge && (
            <Button size="sm" data-primary="" disabled={actions.isBusy || Boolean(reason)} onClick={() => onMerge('merge')}>
              {!stack ? 'Merge' : stack.below.length === 1 ? 'Merge this and the one below' : `Merge this and the ${stack.below.length} below`}
            </Button>
          )}
        </div>
      )}
    </section>
  )
}
