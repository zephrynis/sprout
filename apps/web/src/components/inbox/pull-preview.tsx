import { AlertCircleIcon, ArrowUpRight01Icon, Delete02Icon, Mail01Icon, Search01Icon } from '@hugeicons/core-free-icons'
import { useQuery } from '@tanstack/react-query'
import { Link } from '@tanstack/react-router'
import { Markdown } from '@/components/pull-requests/markdown'
import { reviewSummary } from '@/components/pull-requests/merge-box'
import { CHECKS_LABEL, CheckGlyph, LineCount, PULL_STATE_LABEL, PullStateIcon } from '@/components/pull-requests/pull-meta'
import { Button } from '@/components/ui/button/button'
import { Icon } from '@/components/ui/lib/icons'
import { NotFoundError, type PullRequestNotification } from '@/lib/api/client'
import { conversationQuery, pullRequestQuery, shownOf } from '@/lib/api/pull-requests'
import { ago } from '@/lib/dates'
import { BarButton, EventHeader, PreviewBar } from './issue-preview'
import styles from './issue-preview.module.css'
import { describePullEvent } from './notifications'

/** News about a pull request: what happened, then where the pull request stands now. */
export function PullPreview({
  notification,
  onBack,
  onMarkUnread,
  onDelete,
}: {
  notification: PullRequestNotification
  onBack: () => void
  onMarkUnread: () => void
  onDelete: () => void
}) {
  const { id, number, title, state, repository } = notification.pullRequest
  const pull = useQuery(pullRequestQuery(id))
  const conversation = useQuery(conversationQuery(id))
  const talk = shownOf(conversation)
  const { actor, verb } = describePullEvent(notification)
  const missing = pull.error instanceof NotFoundError
  const shownState = pull.data?.state ?? state
  // The newest words by whoever caused this, when it was about something they wrote.
  const isWritten = ['commented', 'reviewed', 'approved', 'changes_requested'].includes(notification.event)
  const written = isWritten
    ? [
        ...(talk?.comments ?? []).map((comment) => ({ author: comment.author, body: comment.body, at: comment.createdAt })),
        ...(talk?.threads ?? []).flatMap((thread) => thread.comments).map((comment) => ({ author: comment.author, body: comment.body, at: comment.createdAt })),
        ...(talk?.reviews ?? []),
      ]
        .filter((one) => one.author?.name === notification.actor && one.body.trim() !== '')
        .sort((a, b) => b.at.localeCompare(a.at))[0]
    : undefined

  const openPull = (
    <Link to="/pull-requests/$pullRequestId" params={{ pullRequestId: id }} className={styles.openIssue} data-primary="">
      <span>Open pull request</span>
      <Icon icon={ArrowUpRight01Icon} size={16} />
    </Link>
  )
  return (
    <>
      <PreviewBar
        onBack={onBack}
        actions={
          <>
            <BarButton label="Mark as unread" icon={Mail01Icon} onClick={onMarkUnread} />
            <BarButton label="Delete notification" icon={Delete02Icon} onClick={onDelete} />
            {!missing && openPull}
          </>
        }
      >
        <PullStateIcon state={shownState} />
        <span className={styles.crumbTeam}>{repository}</span>
        <span className={styles.crumbKey}>#{number}</span>
      </PreviewBar>
      <div className={styles.previewScroll}>
        <article className={styles.previewBody} aria-label={`#${number}: ${title}`}>
          <section className={styles.eventBlock} aria-label="What happened">
            <EventHeader actor={actor} verb={verb} time={notification.time} />
            {written && (
              <blockquote className={`${styles.quote} ${styles.markdownQuote}`}>
                <Markdown base={pull.data?.url ?? null}>{written.body}</Markdown>
              </blockquote>
            )}
          </section>
          {missing ? (
            <div className={styles.previewNote}>
              <Icon icon={Search01Icon} size={16} />
              <p>This pull request is no longer shown in this workspace.</p>
            </div>
          ) : pull.isError ? (
            <div className={styles.previewNote} role="alert">
              <Icon icon={AlertCircleIcon} size={16} />
              <p>The pull request could not be loaded.</p>
              <Button size="sm" variant="secondary" onClick={() => void pull.refetch()}>
                Try again
              </Button>
            </div>
          ) : (
            <section className={styles.issue} aria-label="Pull request">
              <h2 className={styles.issueTitle}>{pull.data?.title ?? title}</h2>
              {pull.data ? (
                <>
                  <dl className={styles.meta}>
                    <div className={styles.metaItem}>
                      <dt>State</dt>
                      <dd>
                        <PullStateIcon state={pull.data.state} />
                        {PULL_STATE_LABEL[pull.data.state]}
                      </dd>
                    </div>
                    <div className={styles.metaItem}>
                      <dt>Review</dt>
                      <dd>{reviewSummary(pull.data)}</dd>
                    </div>
                    {pull.data.checksState !== 'none' && (
                      <div className={styles.metaItem}>
                        <dt>Checks</dt>
                        <dd>
                          <CheckGlyph state={pull.data.checksState} />
                          {CHECKS_LABEL[pull.data.checksState]}
                        </dd>
                      </div>
                    )}
                    {pull.data.additions !== null && (
                      <div className={styles.metaItem}>
                        <dt>Size</dt>
                        <dd>
                          <LineCount pull={pull.data} />
                        </dd>
                      </div>
                    )}
                    {pull.data.issues.length > 0 && (
                      <div className={styles.metaItem}>
                        <dt>Issues</dt>
                        <dd>{pull.data.issues.map(({ key }) => key).join(', ')}</dd>
                      </div>
                    )}
                  </dl>
                  {talk &&
                    (talk.description.trim() ? (
                      <Markdown base={pull.data.url}>{talk.description}</Markdown>
                    ) : (
                      <p className={styles.descriptionEmpty}>No description.</p>
                    ))}
                  {conversation.isError && (
                    <p role="alert" className={styles.descriptionEmpty}>
                      {talk
                        ? `The text was read ${ago(talk.asOf ?? new Date(conversation.dataUpdatedAt).toISOString())} and could not be updated.`
                        : 'The description could not be loaded.'}
                    </p>
                  )}
                  {talk?.asOf && !conversation.isError && <p className={styles.descriptionEmpty}>Last copy, read {ago(talk.asOf)}. Updating…</p>}
                </>
              ) : (
                <div className={styles.issueLoading} aria-busy="true" aria-label="Loading pull request">
                  <span className={styles.placeholder} style={{ width: '70%' }} />
                  <span className={styles.placeholder} style={{ width: '92%' }} />
                </div>
              )}
              <div className={styles.issueFooter}>{openPull}</div>
            </section>
          )}
        </article>
      </div>
    </>
  )
}
