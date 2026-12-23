import { GitPullRequestCreateIcon, Link01Icon } from '@hugeicons/core-free-icons'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Link } from '@tanstack/react-router'
import { useState } from 'react'
import issueStyles from '@/components/issues/issue-properties.module.css'
import { messageOf } from '@/components/settings/form-footer'
import { Icon } from '@/components/ui/lib/icons'
import { PropertySection } from '@/components/ui/property'
import { pullApi, pullRequestsQuery, shownRepositoriesQuery } from '@/lib/api/pull-requests'
import type { Issue } from '@/lib/types'
import { OpenPullDialog } from './open-pull-dialog'
import { PickDialog } from './pick-dialog'
import { CHECKS_LABEL, CheckGlyph, PULL_STATES, PULL_STATE_LABEL, PullStateIcon } from './pull-meta'
import styles from './pull-properties.module.css'

/** The pull requests an issue is linked to, and ways to add one. Not shown until the workspace shows repositories. */
export function IssuePullRequests({ issue }: { issue: Issue }) {
  const queryClient = useQueryClient()
  const hasRepositories = (useQuery(shownRepositoriesQuery).data?.length ?? 0) > 0
  const [dialog, setDialog] = useState<'link' | 'open' | null>(null)
  const pulls = useQuery({ ...pullRequestsQuery('all', PULL_STATES), enabled: hasRepositories && dialog === 'link' })
  // Fetched with the list above, and the same for everyone in it.
  const open = useQuery({ ...pullRequestsQuery('all', ['draft', 'open']), enabled: hasRepositories, refetchInterval: false })
  const link = useMutation({
    mutationFn: (id: string) => pullApi.link(id, issue.key),
    onSuccess: () => {
      setDialog(null)
      void queryClient.invalidateQueries({ queryKey: ['issues', 'detail', issue.key] })
      void queryClient.invalidateQueries({ queryKey: ['pull-requests'] })
    },
  })
  const linked = issue.linkedPullRequests
  if (!hasRepositories && linked.length === 0) return null
  return (
    <PropertySection id="issue-pull-requests" title="Pull requests">
      <ul className={issueStyles.refList}>
        {linked.map((pull) => (
          <li key={pull.id}>
            <Link
              to="/pull-requests/$pullRequestId"
              params={{ pullRequestId: pull.id }}
              className={issueStyles.ref}
              title={`${pull.repository}#${pull.number}: ${pull.title} (${PULL_STATE_LABEL[pull.state]})`}
            >
              <PullStateIcon state={pull.state} />
              <span className={issueStyles.refKey}>#{pull.number}</span>
              <span className={issueStyles.refText}>{pull.title}</span>
              {(pull.state === 'open' || pull.state === 'draft') && pull.checksState !== 'none' && (
                <span className={styles.end} title={CHECKS_LABEL[pull.checksState]}>
                  <CheckGlyph state={pull.checksState} />
                </span>
              )}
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
        {open.data?.hasAccount && (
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
        items={pulls.data?.pullRequests
          .filter((pull) => !linked.some(({ id }) => id === pull.id))
          .map((pull) => ({ id: pull.id, name: `${pull.repository.name}#${pull.number}`, title: pull.title, icon: <PullStateIcon state={pull.state} /> }))}
        error={link.isError ? messageOf(link.error, 'It could not be linked. Try again.') : null}
        onPick={(id) => link.mutate(id)}
      />
      <OpenPullDialog open={dialog === 'open'} onOpenChange={(next) => setDialog(next ? 'open' : null)} issue={{ key: issue.key, title: issue.title }} />
    </PropertySection>
  )
}
