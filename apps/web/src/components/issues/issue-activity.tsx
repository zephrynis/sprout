import {
  ArrowRight02Icon,
  ArrowTurnBackwardIcon,
  AtIcon,
  BlockedIcon,
  BotIcon,
  Comment01Icon,
  HierarchyIcon,
  Link01Icon,
  PlusSignCircleIcon,
  Tag01Icon,
  UserIcon,
} from '@hugeicons/core-free-icons'
import { Link } from '@tanstack/react-router'
import { useState } from 'react'
import { Markdown } from '@/components/markdown/markdown'
import { Avatar } from '@/components/ui/avatar/avatar'
import { Icon } from '@/components/ui/lib/icons'
import type { Member } from '@/lib/api/client'
import type { ActivityEvent, ActivityType, WorkspaceStatus } from '@/lib/types'
import { AttachmentList } from './attachments'
import { CommentComposer } from './comment-composer'
import styles from './issue-activity.module.css'
import { StatusGlyph, categoryOf, describeRelation } from './issue-meta'
import { useUnsent } from './unsent-comments'

const describeRelated = ({ type, target }: ActivityEvent) => describeRelation(type as Parameters<typeof describeRelation>[0], target)

const EVENT: Record<ActivityType, { icon: typeof UserIcon; describe: (event: ActivityEvent) => string }> = {
  created: { icon: PlusSignCircleIcon, describe: () => 'created the issue' },
  assigned: {
    icon: UserIcon,
    describe: (event) =>
      event.target === event.actor ? 'self-assigned the issue' : `assigned the issue to ${event.target ?? 'someone'}`,
  },
  status_changed: { icon: ArrowRight02Icon, describe: (event) => `moved it to ${event.target ?? 'a new status'}` },
  labeled: { icon: Tag01Icon, describe: (event) => `added the label ${event.target ?? ''}`.trimEnd() },
  parent_set: { icon: HierarchyIcon, describe: (event) => `made it a sub-issue of ${event.target ?? 'another issue'}` },
  parent_removed: { icon: HierarchyIcon, describe: (event) => `removed it from ${event.target ?? 'its parent issue'}` },
  mentioned: { icon: AtIcon, describe: (event) => `mentioned ${event.target ?? 'someone'} in the description` },
  blocked_by_added: { icon: BlockedIcon, describe: describeRelated },
  blocked_by_removed: { icon: BlockedIcon, describe: describeRelated },
  blocking_added: { icon: BlockedIcon, describe: describeRelated },
  blocking_removed: { icon: BlockedIcon, describe: describeRelated },
  related_added: { icon: Link01Icon, describe: describeRelated },
  related_removed: { icon: Link01Icon, describe: describeRelated },
  commented: { icon: Comment01Icon, describe: () => 'commented' },
}

type Author = Pick<ActivityEvent, 'actor' | 'isAgent' | 'agentRunId'>

/** An agent has a sign of its own, so that nobody takes it for the person it works for. */
function Face({ by, className }: { by: Author; className: string }) {
  if (!by.isAgent) return <Avatar name={by.actor} size="sm" className={className} />
  return (
    <span className={`${styles.agentFace} ${className}`} aria-hidden="true">
      <Icon icon={BotIcon} size={14} />
    </span>
  )
}

/** For an agent, this leads to its run if that is known. */
function Actor({ by }: { by: Author }) {
  if (!by.agentRunId) return <span className={styles.actor}>{by.actor}</span>
  return (
    <Link to="/runs/$runId" params={{ runId: by.agentRunId }} className={`${styles.actor} ${styles.agentLink}`} title="Open its run">
      {by.actor}
    </Link>
  )
}

function Comment({
  event,
  issueId,
  isPublic,
  members,
  onReply,
}: {
  event: ActivityEvent
  issueId?: string
  isPublic?: boolean
  members?: Member[]
  onReply?: (body: string, files: File[]) => Promise<unknown>
}) {
  const [replying, setReplying] = useState(false)
  if (useUnsent(event.id) && !replying) setReplying(true)
  const replies = event.replies ?? []

  return (
    <article className={styles.comment} aria-label={`Comment by ${event.actor}`}>
      <header className={styles.commentHead}>
        <Actor by={event} />
        <span className={styles.time}>{event.time}</span>
      </header>
      {event.body && <Markdown breaks members={members} className={styles.commentBody}>{event.body}</Markdown>}
      <AttachmentList attachments={event.attachments} className={styles.files} />

      {replies.length > 0 && (
        <ul className={styles.replies} aria-label="Replies">
          {replies.map((reply) => (
            <li key={reply.id} className={styles.reply}>
              <Face by={reply} className={styles.replyAvatar} />
              <div className={styles.replyMain}>
                <div className={styles.commentHead}>
                  <Actor by={reply} />
                  <span className={styles.time}>{reply.time}</span>
                </div>
                {reply.body && <Markdown breaks members={members} className={styles.commentBody}>{reply.body}</Markdown>}
                <AttachmentList attachments={reply.attachments} className={styles.files} />
              </div>
            </li>
          ))}
        </ul>
      )}

      {onReply && (
        <div className={styles.replyArea}>
          {replying ? (
            <CommentComposer
              about={event.id}
              issueId={issueId!}
              autoFocus
              isPublic={isPublic}
              members={members}
              placeholder={`Reply to ${event.actor}`}
              submitLabel="Reply"
              onCancel={() => setReplying(false)}
              onSubmit={(body, files) => {
                setReplying(false)
                return onReply(body, files)
              }}
            />
          ) : (
            <button type="button" className={styles.replyButton} onClick={() => setReplying(true)}>
              <Icon icon={ArrowTurnBackwardIcon} size={14} />
              Reply
            </button>
          )}
        </div>
      )}
    </article>
  )
}

/** The issue's history, oldest first: changes as quiet one-line events, comments as cards. */
export function IssueActivity({
  events,
  statuses = [],
  issueId,
  isPublic,
  members,
  onReply,
}: {
  events: ActivityEvent[]
  /** The workspace's own, where they are known. */
  statuses?: WorkspaceStatus[]
  /** Needed along with `onReply`. */
  issueId?: string
  /** Says at the reply field who can read it. */
  isPublic?: boolean
  /** Who can be mentioned. */
  members?: Member[]
  /** Comments can only be replied to with this. */
  onReply?: (eventId: string, body: string, files: File[]) => Promise<unknown>
}) {
  if (events.length === 0) return <p className={styles.muted}>No activity yet.</p>
  return (
    <ol className={styles.timeline}>
      {events.map((event) => {
        const meta = EVENT[event.type]
        // Anything with text is a comment and can be replied to.
        if (event.body) {
          return (
            <li key={event.id} className={styles.entry} data-kind="comment">
              <span className={styles.entryMark}>
                <Face by={event} className={styles.entryAvatar} />
              </span>
              <Comment
                event={event}
                issueId={issueId}
                isPublic={isPublic}
                members={members}
                onReply={onReply && !event.isUnsaved ? (body, files) => onReply(event.id, body, files) : undefined}
              />
            </li>
          )
        }
        const status = event.type === 'status_changed' ? categoryOf(event.target, statuses) : undefined
        return (
          <li key={event.id} className={styles.entry}>
            <span className={styles.entryMark}>
              <span className={styles.entryIcon}>
                {status ? (
                  <StatusGlyph status={status} />
                ) : (
                  <Icon icon={meta.icon} size={14} />
                )}
              </span>
            </span>
            <div className={styles.eventMain}>
              <p className={styles.eventLine}>
                <Actor by={event} /> <span className={styles.eventText}>{meta.describe(event)}</span>
                {event.mergedPullRequest && (
                  <span className={styles.eventText}>
                    {' by merging '}
                    <Link to="/pull-requests/$pullRequestId" params={{ pullRequestId: event.mergedPullRequest.id }} className={`${styles.actor} ${styles.agentLink}`}>
                      #{event.mergedPullRequest.number}
                    </Link>
                  </span>
                )}
                <span className={styles.time}>{event.time}</span>
              </p>
              <AttachmentList attachments={event.attachments} />
            </div>
          </li>
        )
      })}
    </ol>
  )
}
