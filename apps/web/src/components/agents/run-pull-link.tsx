import { Link } from '@tanstack/react-router'
import issueStyles from '@/components/issues/issue-properties.module.css'
import { CHECKS_LABEL, CheckGlyph, PULL_STATE_LABEL, PullStateIcon } from '@/components/pull-requests/pull-meta'
import pullStyles from '@/components/pull-requests/pull-properties.module.css'
import type { RunPull } from '@/lib/api/agents'

/** One pull request of a run, as a row. */
export function RunPullLink({ pull }: { pull: RunPull }) {
  return (
    <Link
      to="/pull-requests/$pullRequestId"
      params={{ pullRequestId: pull.id }}
      className={issueStyles.ref}
      title={`#${pull.number}: ${pull.title} (${PULL_STATE_LABEL[pull.state]})`}
    >
      <PullStateIcon state={pull.state} />
      <span className={issueStyles.refKey}>#{pull.number}</span>
      <span className={issueStyles.refText}>{pull.title}</span>
      {pull.checksState !== 'none' && (
        <span className={pullStyles.end} title={CHECKS_LABEL[pull.checksState]}>
          <CheckGlyph state={pull.checksState} />
        </span>
      )}
    </Link>
  )
}
