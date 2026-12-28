import issueStyles from '@/components/issues/issue-properties.module.css'
import type { PullRequestRef } from '@/lib/types'
import { CHECKS_LABEL, CheckGlyph, PULL_STATE_LABEL, PullStateIcon } from './pull-meta'
import styles from './pull-properties.module.css'

export const pullRefTitle = (pull: PullRequestRef) =>
  `${pull.repository}#${pull.number}: ${pull.title} (${PULL_STATE_LABEL[pull.state]})`

/** What stands inside a link to a pull request. */
export function PullRefLine({ pull }: { pull: PullRequestRef }) {
  return (
    <>
      <PullStateIcon state={pull.state} />
      <span className={issueStyles.refKey}>#{pull.number}</span>
      <span className={issueStyles.refText}>{pull.title}</span>
      {(pull.state === 'open' || pull.state === 'draft') && pull.checksState !== 'none' && (
        <span className={styles.end} title={CHECKS_LABEL[pull.checksState]}>
          <CheckGlyph state={pull.checksState} />
        </span>
      )}
    </>
  )
}
