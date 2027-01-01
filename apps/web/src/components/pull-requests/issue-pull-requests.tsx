import { GitPullRequestCreateIcon, Link01Icon } from '@hugeicons/core-free-icons'
import { Link } from '@tanstack/react-router'
import { useState } from 'react'
import issueStyles from '@/components/issues/issue-properties.module.css'
import { Icon } from '@/components/ui/lib/icons'
import { PropertySection } from '@/components/ui/property'
import { messageOf } from '@/lib/api/client'
import { useLinkIssue } from '@/lib/api/pull-requests'
import { useIsGuest } from '@/lib/session'
import { usePullRequests, useRepositories } from '@/lib/sync'
import type { Issue } from '@/lib/types'
import { OpenPullDialog } from './open-pull-dialog'
import { PickDialog } from './pick-dialog'
import { PULL_STATES, PullStateIcon } from './pull-meta'
import styles from './pull-properties.module.css'
import { PullRefLine, pullRefTitle } from './pull-ref'

/** The pull requests an issue is linked to, and ways to add one. Not shown until the workspace shows repositories. */
export function IssuePullRequests({ issue }: { issue: Issue }) {
  const hasRepositories = (useRepositories()?.length ?? 0) > 0
  const isGuest = useIsGuest()
  if (!hasRepositories && issue.linkedPullRequests.length === 0) return null
  return isGuest ? <PullsAtHost issue={issue} /> : <LinkedPulls issue={issue} />
}

/** For guests, who have no pages about pull requests. Whether they can open one is up to the code host. */
function PullsAtHost({ issue }: { issue: Issue }) {
  return (
    <PropertySection id="issue-pull-requests" title="Pull requests">
      <ul className={issueStyles.refList}>
        {issue.linkedPullRequests.map((pull) => (
          <li key={pull.id}>
            <a href={pull.url} target="_blank" rel="noreferrer" className={issueStyles.ref} title={pullRefTitle(pull)}>
              <PullRefLine pull={pull} />
            </a>
          </li>
        ))}
      </ul>
    </PropertySection>
  )
}

function LinkedPulls({ issue }: { issue: Issue }) {
  const [dialog, setDialog] = useState<'link' | 'open' | null>(null)
  const { pullRequests, hasAccount } = usePullRequests({ view: 'all', states: PULL_STATES })
  const link = useLinkIssue()
  const linked = issue.linkedPullRequests
  return (
    <PropertySection id="issue-pull-requests" title="Pull requests">
      <ul className={issueStyles.refList}>
        {linked.map((pull) => (
          <li key={pull.id}>
            <Link
              to="/pull-requests/$pullRequestId"
              params={{ pullRequestId: pull.id }}
              className={issueStyles.ref}
              title={pullRefTitle(pull)}
            >
              <PullRefLine pull={pull} />
            </Link>
          </li>
        ))}
        {linked.length === 0 && <li className={issueStyles.muted}>None linked. Mention {issue.key} in one, or link it here.</li>}
      </ul>
      <div className={styles.buttons}>
        <button type="button" className={styles.textButton} onClick={() => setDialog('link')}>
          <Icon icon={Link01Icon} size={14} />
          Link
        </button>
        {hasAccount && (
          <button type="button" className={styles.textButton} onClick={() => setDialog('open')}>
            <Icon icon={GitPullRequestCreateIcon} size={14} />
            Open pull request
          </button>
        )}
      </div>
      <PickDialog
        open={dialog === 'link'}
        onClose={() => {
          setDialog(null)
          link.reset()
        }}
        title="Link a pull request"
        description={`It then shows ${issue.key}, and is listed here with its state.`}
        placeholder="Search pull requests"
        items={pullRequests
          ?.filter((pull) => !linked.some(({ id }) => id === pull.id))
          .map((pull) => ({ id: pull.id, name: `${pull.repository.name}#${pull.number}`, title: pull.title, icon: <PullStateIcon state={pull.state} /> }))}
        error={link.isError ? messageOf(link.error, 'It could not be linked. Try again.') : null}
        onPick={(pullRequestId) => link.mutate({ pullRequestId, issueId: issue.id, linked: true }, { onSuccess: () => setDialog(null) })}
      />
      <OpenPullDialog open={dialog === 'open'} onOpenChange={(next) => setDialog(next ? 'open' : null)} issue={{ key: issue.key, title: issue.title }} />
    </PropertySection>
  )
}
