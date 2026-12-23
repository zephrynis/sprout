import {
  Cancel01Icon,
  CheckmarkCircle02Icon,
  Clock01Icon,
  GitMergeIcon,
  GitPullRequestClosedIcon,
  GitPullRequestDraftIcon,
  GitPullRequestIcon,
  HelpCircleIcon,
  MinusSignIcon,
} from '@hugeicons/core-free-icons'
import { Icon } from '@/components/ui/lib/icons'
import type { ChecksState, PullRequestSummary, ReviewState } from '@/lib/api/pull-requests'
import type { PullRequestState } from '@/lib/types'
import styles from './pull-meta.module.css'

export const PULL_STATE_LABEL: Record<PullRequestState, string> = { draft: 'Draft', open: 'Open', merged: 'Merged', closed: 'Closed' }
export const PULL_STATES: PullRequestState[] = ['draft', 'open', 'merged', 'closed']

const STATE_ICON = {
  draft: GitPullRequestDraftIcon,
  open: GitPullRequestIcon,
  merged: GitMergeIcon,
  closed: GitPullRequestClosedIcon,
}

const join = (...names: (string | undefined)[]) => names.filter(Boolean).join(' ')

export function PullStateIcon({ state, className }: { state: PullRequestState; className?: string }) {
  return (
    <span className={join(styles.glyph, className)} data-pull-state={state}>
      <Icon icon={STATE_ICON[state]} size={16} />
    </span>
  )
}

/** The state in words, in its colour. */
export function PullStatePill({ state }: { state: PullRequestState }) {
  return (
    <span className={styles.pill} data-pull-state={state}>
      <Icon icon={STATE_ICON[state]} size={14} />
      {PULL_STATE_LABEL[state]}
    </span>
  )
}

export const CHECKS_LABEL: Record<ChecksState, string> = {
  none: 'No checks',
  pending: 'Checks running',
  passing: 'Checks passed',
  failing: 'Checks failed',
  unknown: 'Checks not known',
}
const CHECK_ICON = {
  pending: Clock01Icon,
  passing: CheckmarkCircle02Icon,
  failing: Cancel01Icon,
  skipped: MinusSignIcon,
  unknown: HelpCircleIcon,
}

export function CheckGlyph({ state, className }: { state: keyof typeof CHECK_ICON; className?: string }) {
  return (
    <span className={join(styles.glyph, className)} data-check={state}>
      <Icon icon={CHECK_ICON[state]} size={16} />
    </span>
  )
}

export const REVIEW_LABEL: Record<ReviewState, string> = {
  none: 'No reviews yet',
  pending: 'Waiting for review',
  approved: 'Approved',
  changes_requested: 'Changes requested',
}

/** Lines added and removed: the ones that matter, with everything on hover. */
export function LineCount({ pull, className }: { pull: Pick<PullRequestSummary, 'additions' | 'deletions' | 'coreAdditions' | 'coreDeletions'>; className?: string }) {
  if (pull.additions === null || pull.deletions === null) return null
  // One that only touches tests or documentation still has a size.
  const isCore = pull.coreAdditions !== null && pull.coreDeletions !== null && pull.coreAdditions + pull.coreDeletions > 0
  const added = isCore ? pull.coreAdditions! : pull.additions
  const removed = isCore ? pull.coreDeletions! : pull.deletions
  const leavesOut = isCore && (added !== pull.additions || removed !== pull.deletions)
  const title = leavesOut
    ? `${pull.additions} added and ${pull.deletions} removed in all. Shown without tests, documentation, configuration and generated files.`
    : `${added} added, ${removed} removed`
  return (
    <span className={join(styles.lines, className)} title={title}>
      <span className={styles.srOnly}>{title}</span>
      <span aria-hidden="true" className={styles.added}>+{added}</span>
      <span aria-hidden="true" className={styles.removed}>−{removed}</span>
      {leavesOut && <span aria-hidden="true" className={styles.partial}>*</span>}
    </span>
  )
}
