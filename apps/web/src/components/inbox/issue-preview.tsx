import { ArrowUpRight01Icon, Delete02Icon, Mail01Icon, Search01Icon } from '@hugeicons/core-free-icons'
import { Link } from '@tanstack/react-router'
import type { ReactNode } from 'react'
import { PRIORITY_LABEL, PriorityGlyph, StatusGlyph, categoryOf, describeRelation } from '@/components/issues/issue-meta'
import { Markdown } from '@/components/markdown/markdown'
import { Avatar } from '@/components/ui/avatar/avatar'
import { InlineError } from '@/components/ui/error-state'
import { Icon } from '@/components/ui/lib/icons'
import { NotFoundError } from '@/lib/api/client'
import { plainText } from '@/lib/plain-text'
import { currentUserName } from '@/lib/session'
import { useIssueDetail, useMembers, useStatuses, useTeams } from '@/lib/sync'
import type { Issue } from '@/lib/types'
import styles from './issue-preview.module.css'
import { type IssueNews, findComment, verbFor } from './notifications'
import { BarButton, EventHeader, PreviewBar } from './preview-parts'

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
    case 'parent_set':
      return `made it a sub-issue of ${event.target ?? 'another issue'}`
    case 'parent_removed':
      return `removed it from ${event.target ?? 'its parent issue'}`
    case 'mentioned':
      return `mentioned ${event.target ?? 'someone'} in the description`
    case 'blocked_by_added':
    case 'blocked_by_removed':
    case 'blocking_added':
    case 'blocking_removed':
    case 'related_added':
    case 'related_removed':
      return describeRelation(event.type, event.target)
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
              {event.body && <span className={styles.recentBody}>{plainText(event.body)}</span>}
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
  notification: IssueNews
  onBack: () => void
  onMarkUnread: () => void
  onDelete: () => void
}) {
  const key = notification.issue.key
  const { issue, isRead, error, retry } = useIssueDetail(key)
  const team = useTeams()?.find((candidate) => candidate.id === issue?.teamId)
  const members = useMembers()
  const statuses = useStatuses() ?? []
  const comment = findComment(issue, notification)
  const words = comment?.body ?? notification.excerpt
  const missing = issue === null || error instanceof NotFoundError
  const status = issue?.status ?? notification.issue.status

  const openIssue = (
    <Link to="/issues/$issueKey" params={{ issueKey: key }} className={styles.openIssue} data-primary="">
      <span>Open issue</span>
      <Icon icon={ArrowUpRight01Icon} size={16} />
    </Link>
  )

  let event: ReactNode
  if (notification.type === 'comment' || notification.type === 'mention') {
    event = (
      <>
        <EventHeader actor={notification.actor} verb={verbFor(notification)} time={notification.time} />
        {comment?.parent && (
          <p className={styles.replyTo}>
            In reply to <span className={styles.replyToName}>{comment.parent.actor}</span>
            {comment.parent.body && <span className={styles.replyToBody}>: {plainText(comment.parent.body)}</span>}
          </p>
        )}
        {words && (
          <blockquote className={`${styles.quote} ${styles.markdownQuote}`}>
            <Markdown breaks members={members}>{words}</Markdown>
          </blockquote>
        )}
      </>
    )
  } else if (notification.type === 'status') {
    const target = notification.target
    const targetStatus = categoryOf(target, statuses)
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
            <BarButton label="Mark as unread" icon={Mail01Icon} shortcut="toggleRead" onClick={onMarkUnread} />
            <BarButton label="Delete notification" icon={Delete02Icon} shortcut="remove" onClick={onDelete} />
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
          ) : (
            <section className={styles.issue} aria-label="Issue">
              <h2 className={styles.issueTitle}>{issue?.title ?? notification.issue.title}</h2>
              {issue && (
                <>
                  <dl className={styles.meta}>
                    <div className={styles.metaItem}>
                      <dt>Status</dt>
                      <dd data-field="status">
                        <StatusGlyph status={issue.status} />
                        {issue.statusName}
                      </dd>
                    </div>
                    <div className={styles.metaItem}>
                      <dt>Priority</dt>
                      <dd data-field="priority">
                        <PriorityGlyph priority={issue.priority} />
                        {PRIORITY_LABEL[issue.priority]}
                      </dd>
                    </div>
                    <div className={styles.metaItem}>
                      <dt>Assignee</dt>
                      <dd data-field="assignee">
                        {issue.assignee ? (
                          <>
                            <Avatar name={issue.assignee.name} size="sm" className={styles.metaAvatar} />
                            {issue.assignee.name}
                          </>
                        ) : (
                          'Unassigned'
                        )}
                      </dd>
                    </div>
                    {issue.project && (
                      <div className={styles.metaItem}>
                        <dt>Project</dt>
                        <dd data-field="project">{issue.project.name}</dd>
                      </div>
                    )}
                  </dl>
                  {issue.labels.length > 0 && (
                    <ul className={styles.labels} aria-label="Labels">
                      {issue.labels.map((label) => (
                        <li key={label.id} className={styles.label}>
                          {label.name}
                        </li>
                      ))}
                    </ul>
                  )}
                </>
              )}
              {issue && isRead ? (
                <>
                  {issue.description.trim() ? (
                    <Markdown breaks members={members} className={styles.description}>{issue.description}</Markdown>
                  ) : (
                    <p className={styles.descriptionEmpty}>No description.</p>
                  )}
                  <RecentActivity issue={issue} />
                </>
              ) : error ? (
                <InlineError onRetry={retry}>The rest of the issue could not be loaded.</InlineError>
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
