import { Cancel01Icon, CheckmarkCircle02Icon, Comment01Icon } from '@hugeicons/core-free-icons'
import { Link } from '@tanstack/react-router'
import type { ReactNode } from 'react'
import { AGENT_VERDICT } from '@/components/agents/runs'
import activityStyles from '@/components/issues/issue-activity.module.css'
import { Markdown } from '@/components/markdown/markdown'
import { Avatar } from '@/components/ui/avatar/avatar'
import { Icon } from '@/components/ui/lib/icons'
import type { Conversation, PullRequest, PullReview } from '@/lib/api/pull-requests'
import { Byline, CommentBody, ThreadCard } from './thread-card'
import styles from './timeline.module.css'
import type { PullActions } from './use-pull'

const VERDICT: Record<PullReview['verdict'], { icon: typeof Comment01Icon; text: string }> = {
  approved: { icon: CheckmarkCircle02Icon, text: 'approved' },
  changes_requested: { icon: Cancel01Icon, text: 'asked for changes' },
  commented: { icon: Comment01Icon, text: 'reviewed' },
}

/** Where a thread is, leading to those lines in the diff. */
export function ThreadPlace({ pullRequestId, path, line, startLine }: { pullRequestId: string; path: string; line: number | null; startLine: number | null }) {
  const lines = line === null ? '' : startLine ? `:${startLine}-${line}` : `:${line}`
  return (
    <Link to="/pull-requests/$pullRequestId" params={{ pullRequestId }} search={{ tab: 'diff', file: path }} className={styles.place} title={path}>
      {path}
      {lines}
    </Link>
  )
}

/** Everything people have said, oldest first. A review with only line comments shows as those. */
export function Timeline({ conversation, pull, actions }: { conversation: Conversation; pull: PullRequest; actions: PullActions }) {
  const entries: { at: string; key: string; mark: ReactNode; kind?: 'comment'; content: ReactNode }[] = [
    ...conversation.comments.map((comment) => ({
      at: comment.createdAt,
      key: comment.id,
      kind: 'comment' as const,
      mark: <Avatar name={comment.author?.name ?? '?'} size="sm" className={activityStyles.entryAvatar} aria-hidden="true" />,
      content: (
        <article className={styles.card} aria-label={`Comment by ${comment.author?.name ?? 'a deleted account'}`}>
          <CommentBody comment={comment} pull={pull} actions={actions} />
        </article>
      ),
    })),
    ...conversation.threads.map((thread) => ({
      at: thread.comments[0]?.createdAt ?? '',
      key: thread.id,
      kind: 'comment' as const,
      mark: (
        <span className={activityStyles.entryIcon}>
          <Icon icon={Comment01Icon} size={14} />
        </span>
      ),
      content: (
        <ThreadCard thread={thread} pull={pull} actions={actions} place={<ThreadPlace pullRequestId={pull.id} path={thread.path} line={thread.line} startLine={thread.startLine} />} />
      ),
    })),
    ...conversation.reviews
      .filter((review) => review.verdict !== 'commented' || review.body.trim() !== '')
      .map((review) => ({
        at: review.at,
        key: `review-${review.id}`,
        mark: (
          <span className={activityStyles.entryIcon} data-verdict={review.verdict}>
            <Icon icon={VERDICT[review.verdict].icon} size={14} />
          </span>
        ),
        content: (
          <div className={activityStyles.eventMain}>
            <p className={activityStyles.eventLine}>
              <Byline
                name={review.author?.name ?? 'Deleted account'}
                at={review.at}
                isByAgent={Boolean(review.agent)}
                suffix={
                  review.agent ? (
                    <>
                      {' '}
                      reviewed {review.agent.commit.slice(0, 7)}: {AGENT_VERDICT[review.agent.verdict].toLowerCase()}
                      {review.agent.commit !== pull.headSha && (
                        <span className={styles.outdated} title="Something was pushed after this review">
                          Out of date
                        </span>
                      )}{' '}
                    </>
                  ) : (
                    <> {VERDICT[review.verdict].text}</>
                  )
                }
              />
            </p>
            {review.body.trim() !== '' && (
              <div className={styles.card}>
                <Markdown base={pull.url}>{review.body}</Markdown>
              </div>
            )}
          </div>
        ),
      })),
  ].sort((a, b) => a.at.localeCompare(b.at))

  if (entries.length === 0) return <p className={activityStyles.muted}>Nobody has said anything yet.</p>
  return (
    <>
      <ol className={`${activityStyles.timeline} ${styles.timeline}`}>
        {entries.map(({ key, kind, mark, content }) => (
          <li key={key} className={activityStyles.entry} data-kind={kind}>
            <span className={activityStyles.entryMark}>{mark}</span>
            {content}
          </li>
        ))}
      </ol>
      {conversation.truncated && (
        <p className={activityStyles.muted}>
          There is more than Sprout shows.{' '}
          {pull.url && (
            <a href={pull.url} target="_blank" rel="noreferrer" className={styles.link}>
              Read the rest on {pull.integration.name}
            </a>
          )}
        </p>
      )}
    </>
  )
}
