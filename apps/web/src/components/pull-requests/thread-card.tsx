import { ArrowTurnBackwardIcon, CheckmarkCircle02Icon, Delete02Icon, MoreHorizontalIcon, PencilEdit01Icon } from '@hugeicons/core-free-icons'
import { useState, type ReactNode } from 'react'
import { ActionItem, ActionMenu } from '@/components/ui/action-menu'
import activityStyles from '@/components/issues/issue-activity.module.css'
import { Markdown } from '@/components/markdown/markdown'
import { TextComposer } from '@/components/markdown/text-composer'
import { Avatar } from '@/components/ui/avatar/avatar'
import { ConfirmDialog } from '@/components/ui/confirm-dialog'
import { Icon } from '@/components/ui/lib/icons'
import type { PullComment, PullRequest, PullThread } from '@/lib/api/pull-requests'
import { relativeTime } from '@/lib/api/client'
import { ago } from '@/lib/dates'
import { AccountChanged } from './acting-as'
import styles from './thread-card.module.css'
import type { PullActions } from './use-pull'

/** Who wrote something and when, linked to its place at the host. */
export function Byline({ name, at, url, suffix, isBot, isByAgent }: { name: string; at: string; url?: string | null; suffix?: ReactNode; isBot?: boolean; isByAgent?: boolean }) {
  return (
    <span className={styles.byline}>
      <span className={activityStyles.actor}>{name}</span>
      {isBot && <span className={styles.bot}>Bot</span>}
      {isByAgent && (
        <span className={styles.bot} title={`Written by an agent, in the name of ${name}`}>
          Agent
        </span>
      )}
      {suffix}
      {url ? (
        <a className={activityStyles.time} href={url} target="_blank" rel="noreferrer" title={`${ago(at)}. Open at the host.`}>
          {relativeTime(at)}
        </a>
      ) : (
        <span className={activityStyles.time} title={ago(at)}>
          {relativeTime(at)}
        </span>
      )}
    </span>
  )
}

/** One comment, with editing and deleting for whoever wrote it. */
export function CommentBody({ comment, pull, actions }: { comment: PullComment; pull: PullRequest; actions: PullActions }) {
  const [mode, setMode] = useState<'edit' | 'delete' | null>(null)
  const isMine = comment.author !== null && comment.author.name === actions.account?.name
  const mayEdit = isMine && actions.can('edit_comment') !== undefined
  return (
    <div className={styles.comment}>
      <div className={styles.head}>
        <Byline
          name={comment.author?.name ?? 'Deleted account'}
          at={comment.createdAt}
          url={comment.url}
          isBot={comment.isBot}
          isByAgent={comment.isByAgent}
        />
        {comment.editedAt && <span className={styles.edited}>edited</span>}
        {mayEdit && mode !== 'edit' && (
          <ActionMenu
            label="Comment actions"
            trigger={
              <button type="button" className={styles.more} aria-label="Comment actions">
                <Icon icon={MoreHorizontalIcon} size={16} />
              </button>
            }
          >
            <ActionItem icon={<Icon icon={PencilEdit01Icon} size={16} />} onSelect={() => setMode('edit')}>
              Edit
            </ActionItem>
            <ActionItem icon={<Icon icon={Delete02Icon} size={16} />} onSelect={() => setMode('delete')} danger>
              Delete
            </ActionItem>
          </ActionMenu>
        )}
      </div>
      {mode === 'edit' ? (
        <TextComposer
          autoFocus
          label="Edit comment"
          initial={comment.body}
          submitLabel="Save"
          base={pull.url}
          onCancel={() => setMode(null)}
          onSubmit={async (body) => {
            const worked = await actions.run({ kind: 'edit_comment', commentId: comment.id, body })
            if (worked) setMode(null)
            return worked
          }}
        />
      ) : (
        <Markdown base={pull.url}>{comment.body}</Markdown>
      )}
      {mode === 'delete' && (
        <ConfirmDialog
          title="Delete this comment?"
          description={`It is deleted on ${pull.integration.name} as ${actions.account?.name ?? 'you'}, and cannot be brought back.`}
          confirmLabel="Delete comment"
          isDisabled={actions.isBusy}
          onConfirm={() => {
            setMode(null)
            void actions.run({ kind: 'delete_comment', commentId: comment.id })
          }}
          onClose={() => setMode(null)}
        >
          <AccountChanged from={actions.account} to={actions.accountChangedTo} onAccept={actions.acceptAccount} />
        </ConfirmDialog>
      )}
    </div>
  )
}

/** A conversation about some lines, wherever it is shown. Resolved ones start folded. */
export function ThreadCard({ thread, pull, actions, place }: { thread: PullThread; pull: PullRequest; actions: PullActions; place?: ReactNode }) {
  const [isOpen, setIsOpen] = useState(!thread.isResolved)
  const [isReplying, setIsReplying] = useState(false)
  const host = pull.integration.name
  const mayReply = actions.can('reply') !== undefined
  const mayResolve = actions.can('resolve') !== undefined
  const link = thread.comments[0]?.url ?? pull.url
  const elsewhere = (['reply', 'resolve'] as const).filter((kind) => actions.isElsewhere(kind))
  return (
    <article className={styles.card} aria-label={`Thread on ${thread.path}`}>
      {(place || thread.isResolved) && (
        <header className={styles.place}>
          {place}
          {thread.isOutdated && <span className={styles.tag}>Outdated</span>}
          {thread.isResolved && (
            <button type="button" className={styles.fold} aria-expanded={isOpen} onClick={() => setIsOpen((value) => !value)}>
              <Icon icon={CheckmarkCircle02Icon} size={14} />
              Resolved, {isOpen ? 'hide' : `show ${thread.comments.length}`}
            </button>
          )}
        </header>
      )}
      {isOpen && (
        <>
          <ul className={styles.comments}>
            {thread.comments.map((comment) => (
              <li key={comment.id}>
                <Avatar name={comment.author?.name ?? '?'} size="sm" className={styles.avatar} aria-hidden="true" />
                <CommentBody comment={comment} pull={pull} actions={actions} />
              </li>
            ))}
          </ul>
          {isReplying ? (
            <div className={styles.reply}>
              <TextComposer
                autoFocus
                label="Reply"
                submitLabel="Reply"
                base={pull.url}
                onCancel={() => setIsReplying(false)}
                onSubmit={async (body) => {
                  const worked = await actions.run({ kind: 'reply', threadId: thread.id, body })
                  if (worked) setIsReplying(false)
                  return worked
                }}
              />
            </div>
          ) : (
            (mayReply || mayResolve || elsewhere.length > 0) && (
              <div className={styles.foot}>
                {mayReply && (
                  <button type="button" className={activityStyles.replyButton} onClick={() => setIsReplying(true)}>
                    <Icon icon={ArrowTurnBackwardIcon} size={14} />
                    Reply
                  </button>
                )}
                {mayResolve && (
                  <button
                    type="button"
                    className={activityStyles.replyButton}
                    disabled={actions.isBusy}
                    onClick={() => void actions.run({ kind: 'resolve', threadId: thread.id, resolved: !thread.isResolved }).then((worked) => worked && setIsOpen(thread.isResolved))}
                  >
                    <Icon icon={CheckmarkCircle02Icon} size={14} />
                    {thread.isResolved ? 'Reopen' : 'Resolve'}
                  </button>
                )}
                {elsewhere.length > 0 && link && (
                  <a className={activityStyles.replyButton} href={link} target="_blank" rel="noreferrer">
                    {elsewhere.length === 2 ? 'Reply or resolve' : elsewhere[0] === 'reply' ? 'Reply' : 'Resolve'} on {host}
                  </a>
                )}
              </div>
            )
          )}
        </>
      )}
    </article>
  )
}
