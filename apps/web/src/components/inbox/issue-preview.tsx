import { AlertCircleIcon, ArrowLeft01Icon, ArrowUpRight01Icon, Delete02Icon, Mail01Icon, Search01Icon } from '@hugeicons/core-free-icons'
import { useQuery } from '@tanstack/react-query'
import { Link } from '@tanstack/react-router'
import type { ReactNode } from 'react'
import { ISSUE_STATUS_LABEL, PRIORITY_LABEL, PriorityGlyph, StatusGlyph } from '@/components/issues/issue-meta'
import { Markdown } from '@/components/pull-requests/markdown'
import { Avatar } from '@/components/ui/avatar/avatar'
import { Button } from '@/components/ui/button/button'
import { Icon } from '@/components/ui/lib/icons'
import { Tooltip } from '@/components/ui/tooltip/tooltip'
import { NotFoundError, type IssueNotification } from '@/lib/api/client'
import { issueQuery, teamsQuery } from '@/lib/api/queries'
import { currentUserName } from '@/lib/session'
import type { Issue, IssueStatus } from '@/lib/types'
import styles from './issue-preview.module.css'
import { findComment } from './notifications'

/** A quiet square icon button with a tooltip, for the preview's top bar. */
export function BarButton({ label, icon, onClick }: { label: string; icon: typeof Mail01Icon; onClick: () => void }) {
  return (
    <Tooltip content={label}>
      <button type="button" className={styles.iconButton} aria-label={label} onClick={onClick}>
        <Icon icon={icon} size={16} />
      </button>
    </Tooltip>
  )
}

export function PreviewBar({ onBack, children, actions }: { onBack: () => void; children: ReactNode; actions: ReactNode }) {
  return (
    <div className={styles.previewBar}>
      <button type="button" className={styles.back} onClick={onBack} aria-label="Back to inbox">
        <Icon icon={ArrowLeft01Icon} size={16} />
        <span>Inbox</span>
      </button>
      <div className={styles.previewCrumb}>{children}</div>
      <div className={styles.previewActions}>{actions}</div>
    </div>
  )
}

export function EventHeader({ actor, verb, time }: { actor: string; verb: string; time: string }) {
  return (
    <div className={styles.event}>
      <Avatar name={actor} size="sm" className={styles.eventAvatar} />
      <p className={styles.eventText}>
        <span className={styles.eventActor}>{actor}</span> {verb}
        <span className={styles.eventTime}> · {time === 'now' ? 'just now' : `${time} ago`}</span>
      </p>
    </div>
  )
}

function describeEvent(event: Issue['activity'][number]) {
  switch (event.type) {
    case 'created':
      return 'created the issue'
    case 'assigned':
      if (!event.target) return 'changed the assignee'
      return event.target === currentUserName() ? 'assigned you' : `assigned ${event.target}`
    case 'status_changed':
      return `moved it to ${event.target ?? 'a new status'}`
    case 'labeled':
      return event.target ? `added ${event.target}` : 'changed the labels'
    case 'commented':
      return 'commented'
    default:
      return 'updated the issue'
  }
}

/** The last few things that happened on the issue, newest first, so the pane shows the conversation around the event. */
function RecentActivity({ issue }: { issue: Issue }) {
  const events = issue.activity.slice(-4).reverse()
  if (events.length === 0) return null
  const more = issue.activity.length - events.length
  return (
    <section className={styles.recent} aria-labelledby="inbox-recent">
      <h3 id="inbox-recent" className={styles.recentTitle}>
        Recent activity
      </h3>
      <ol className={styles.recentList}>
        {events.map((event) => (
          <li key={event.id} className={styles.recentItem}>
            <Avatar name={event.actor} size="sm" className={styles.metaAvatar} />
            <span className={styles.recentText}>
              <span className={styles.recentLine}>
                <span className={styles.recentActor}>{event.actor}</span> {describeEvent(event)}
                {(event.replies?.length ?? 0) > 0 && (
                  <span className={styles.recentTime}>
                    {' '}
                    · {event.replies!.length} {event.replies!.length === 1 ? 'reply' : 'replies'}
                  </span>
                )}
              </span>
              {event.body && <span className={styles.recentBody}>{event.body}</span>}
            </span>
            <span className={styles.recentTime}>{event.time}</span>
          </li>
        ))}
      </ol>
      {more > 0 && (
        <p className={styles.recentMore}>
          {more} earlier {more === 1 ? 'event' : 'events'} on the issue page
        </p>
      )}
    </section>
  )
}

/** A notification in full: what happened, then the issue as it is now. */
export function IssuePreview({
  notification,
  onBack,
  onMarkUnread,
  onDelete,
}: {
  notification: IssueNotification
  onBack: () => void
  onMarkUnread: () => void
  onDelete: () => void
}) {
  const key = notification.issue.key
  const issue = useQuery(issueQuery(key))
  const team = useQuery(teamsQuery).data?.find((candidate) => candidate.id === issue.data?.teamId)
  const comment = notification.type === 'comment' ? findComment(issue.data, notification) : undefined
  const missing = issue.error instanceof NotFoundError
  const status = issue.data?.status ?? notification.issue.status

  const openIssue = (
    <Link to="/issues/$issueKey" params={{ issueKey: key }} className={styles.openIssue} data-primary="">
      <span>Open issue</span>
      <Icon icon={ArrowUpRight01Icon} size={16} />
    </Link>
  )

  let event: ReactNode
  if (notification.type === 'comment') {
    event = (
      <>
        <EventHeader
          actor={notification.actor}
          verb={notification.isReply ? 'replied' : 'commented'}
          time={notification.time}
        />
        {comment?.parent && (
          <p className={styles.replyTo}>
            In reply to <span className={styles.replyToName}>{comment.parent.actor}</span>
            {comment.parent.body && <span className={styles.replyToBody}>: {comment.parent.body}</span>}
          </p>
        )}
        {comment ? (
          <blockquote className={notification.agentRunId ? `${styles.quote} ${styles.markdownQuote}` : styles.quote}>
            {notification.agentRunId ? <Markdown base={null}>{comment.body}</Markdown> : comment.body}
          </blockquote>
        ) : issue.isPending ? (
          <div className={styles.quote} aria-hidden="true">
            <span className={styles.placeholder} style={{ width: '86%' }} />
            <span className={styles.placeholder} style={{ width: '60%' }} />
          </div>
        ) : null}
      </>
    )
  } else if (notification.type === 'status') {
    const target = notification.target
    const targetStatus = Object.entries(ISSUE_STATUS_LABEL).find(([, label]) => label === target)?.[0] as
      IssueStatus | undefined
    event = (
      <>
        <EventHeader actor={notification.actor} verb="changed the status" time={notification.time} />
        <p className={styles.change}>
          {targetStatus && <StatusGlyph status={targetStatus} />}
          <span>Moved to {target ?? 'a new status'}</span>
        </p>
      </>
    )
  } else {
    event = <EventHeader actor={notification.actor} verb="assigned this issue to you" time={notification.time} />
  }

  return (
    <>
      <PreviewBar
        onBack={onBack}
        actions={
          <>
            <BarButton label="Mark as unread" icon={Mail01Icon} onClick={onMarkUnread} />
            <BarButton label="Delete notification" icon={Delete02Icon} onClick={onDelete} />
            {!missing && openIssue}
          </>
        }
      >
        <StatusGlyph status={status} />
        {team && <span className={styles.crumbTeam}>{team.name}</span>}
        {team && (
          <span className={styles.crumbSep} aria-hidden="true">
            /
          </span>
        )}
        <span className={styles.crumbKey}>{key}</span>
      </PreviewBar>

      <div className={styles.previewScroll}>
        <article className={styles.previewBody} aria-label={`${key}: ${notification.issue.title}`}>
          <section className={styles.eventBlock} aria-label="What happened">
            {event}
          </section>

          {missing ? (
            <div className={styles.previewNote}>
              <Icon icon={Search01Icon} size={16} />
              <p>This issue no longer exists. It may have been deleted.</p>
            </div>
          ) : issue.isError ? (
            <div className={styles.previewNote} role="alert">
              <Icon icon={AlertCircleIcon} size={16} />
              <p>The issue could not be loaded.</p>
              <Button size="sm" variant="secondary" onClick={() => void issue.refetch()}>
                Try again
              </Button>
            </div>
          ) : (
            <section className={styles.issue} aria-label="Issue">
              <h2 className={styles.issueTitle}>{issue.data?.title ?? notification.issue.title}</h2>
              {issue.data ? (
                <>
                  <dl className={styles.meta}>
                    <div className={styles.metaItem}>
                      <dt>Status</dt>
                      <dd>
                        <StatusGlyph status={issue.data.status} />
                        {ISSUE_STATUS_LABEL[issue.data.status]}
                      </dd>
                    </div>
                    <div className={styles.metaItem}>
                      <dt>Priority</dt>
                      <dd>
                        <PriorityGlyph priority={issue.data.priority} />
                        {PRIORITY_LABEL[issue.data.priority]}
                      </dd>
                    </div>
                    <div className={styles.metaItem}>
                      <dt>Assignee</dt>
                      <dd>
                        {issue.data.assignee ? (
                          <>
                            <Avatar name={issue.data.assignee.name} size="sm" className={styles.metaAvatar} />
                            {issue.data.assignee.name}
                          </>
                        ) : (
                          'Unassigned'
                        )}
                      </dd>
                    </div>
                    {issue.data.project && (
                      <div className={styles.metaItem}>
                        <dt>Project</dt>
                        <dd>{issue.data.project.name}</dd>
                      </div>
                    )}
                  </dl>
                  {issue.data.labels.length > 0 && (
                    <ul className={styles.labels} aria-label="Labels">
                      {issue.data.labels.map((label) => (
                        <li key={label.id} className={styles.label}>
                          {label.name}
                        </li>
                      ))}
                    </ul>
                  )}
                  {issue.data.description ? (
                    <p className={styles.description}>{issue.data.description}</p>
                  ) : (
                    <p className={styles.descriptionEmpty}>No description.</p>
                  )}
                  <RecentActivity issue={issue.data} />
                </>
              ) : (
                <div className={styles.issueLoading} aria-busy="true" aria-label="Loading issue">
                  <span className={styles.placeholder} style={{ width: '70%' }} />
                  <span className={styles.placeholder} style={{ width: '92%' }} />
                  <span className={styles.placeholder} style={{ width: '84%' }} />
                </div>
              )}
              <div className={styles.issueFooter}>{openIssue}</div>
            </section>
          )}
        </article>
      </div>
    </>
  )
}
