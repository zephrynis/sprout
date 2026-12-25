import { useQuery } from '@tanstack/react-query'
import { Link } from '@tanstack/react-router'
import { useState } from 'react'
import { SettingsButton } from '@/components/settings/settings-button'
import { Section, row } from '@/components/settings/settings-layout'
import { ErrorState } from '@/components/ui/error-state'
import { SkeletonBlock } from '@/components/ui/skeleton-block'
import { type RecordedAction, recordedActionsQuery } from '@/lib/api/pull-requests'
import { ago } from '@/lib/dates'
import styles from './connections.module.css'

const ACTION: Record<string, string> = {
  comment: 'Commented on',
  edit_comment: 'Edited a comment on',
  delete_comment: 'Deleted a comment on',
  review: 'Reviewed',
  agent_review: 'Had an agent review',
  approve: 'Approved',
  request_changes: 'Asked for changes on',
  reply: 'Replied on',
  resolve: 'Resolved a thread on',
  reopen_thread: 'Reopened a thread on',
  request_reviewers: 'Changed the reviewers of',
  merge: 'Merged',
  enable_auto_merge: 'Set to merge by itself:',
  disable_auto_merge: 'Stopped from merging by itself:',
  update_branch: 'Updated the branch of',
  draft: 'Turned into a draft:',
  ready: 'Marked ready for review:',
  close: 'Closed',
  reopen: 'Reopened',
  edit: 'Edited',
  labels: 'Changed the labels of',
  rerun_checks: 'Ran the checks again of',
  open: 'Opened a pull request in',
}
const RESULT: Partial<Record<RecordedAction['result'], string>> = {
  partial: 'only partly done',
  pending: 'still going on',
  refused: 'refused',
  failed: 'did not work',
  unknown: 'no answer, so not certain',
  started: 'interrupted, so not certain',
}
const FIRST = 5

/** What was done at code hosts from Sprout. Left out until there is something to show. */
export function RecordedActions({ scope }: { scope: 'mine' | 'workspace' }) {
  const actions = useQuery(recordedActionsQuery(scope))
  const [showsAll, setShowsAll] = useState(false)
  if (actions.isSuccess && actions.data.length === 0) return null
  const shown = showsAll ? actions.data : actions.data?.slice(0, FIRST)
  return (
    <Section
      title="Done from Sprout"
      description={
        scope === 'mine'
          ? 'What you did to pull requests from this workspace in the last 90 days.'
          : 'What people did to pull requests from this workspace in the last 90 days, each with their own account.'
      }
    >
      {actions.isPending ? (
        <SkeletonBlock label="Loading" className="h-14" />
      ) : actions.isError ? (
        <ErrorState title="This could not be loaded" onRetry={() => actions.refetch()} />
      ) : (
        <>
          <ul className="rounded-lg border">
            {shown?.map((action) => (
              <li key={action.id} className={row}>
                <div className={styles.info}>
                  <p className="text-sm">
                    {ACTION[action.action] ?? action.action}{' '}
                    {action.pullRequestId ? (
                      <Link className={styles.link} to="/pull-requests/$pullRequestId" params={{ pullRequestId: action.pullRequestId }}>
                        {action.repository}#{action.number}
                      </Link>
                    ) : (
                      `${action.repository}${action.number === null ? '' : `#${action.number}`}`
                    )}
                    {RESULT[action.result] && <span className={styles.problem}> ({RESULT[action.result]})</span>}
                  </p>
                  <p className="text-xs text-muted-foreground">
                    {[
                      scope === 'workspace' && (action.person ?? 'Deleted user'),
                      `as ${action.account}`,
                      action.headSha && `at ${action.headSha.slice(0, 7)}`,
                      ago(action.createdAt),
                    ]
                      .filter(Boolean)
                      .join(' · ')}
                  </p>
                </div>
              </li>
            ))}
          </ul>
          {actions.data.length > FIRST && (
            <SettingsButton compact className="self-start" onClick={() => setShowsAll((value) => !value)}>
              {showsAll ? 'Show fewer' : `Show ${actions.data.length === 100 ? 'the last 100' : `all ${actions.data.length}`}`}
            </SettingsButton>
          )}
        </>
      )}
    </Section>
  )
}
