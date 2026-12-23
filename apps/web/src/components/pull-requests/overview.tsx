import { AlertCircleIcon, PencilEdit01Icon } from '@hugeicons/core-free-icons'
import { useQuery } from '@tanstack/react-query'
import { useState } from 'react'
import activityStyles from '@/components/issues/issue-activity.module.css'
import { messageOf } from '@/components/settings/form-footer'
import { Button } from '@/components/ui/button/button'
import { EditableText } from '@/components/ui/editable-text'
import { Icon } from '@/components/ui/lib/icons'
import { type PullRequest, conversationQuery, shownOf } from '@/lib/api/pull-requests'
import { ago } from '@/lib/dates'
import { ActingProblem } from './acting-as'
import { Markdown } from './markdown'
import { MergeBox } from './merge-box'
import type { MergeKind } from './merge-dialog'
import { LineCount, PullStatePill } from './pull-meta'
import { PullProperties } from './pull-properties'
import styles from './pull-request-page.module.css'
import { TextComposer } from './text-composer'
import { Timeline } from './timeline'
import type { PullActions } from './use-pull'

/** What it is about, what people say, and how far it is. */
export function Overview({ pull, actions, onMerge }: { pull: PullRequest; actions: PullActions; onMerge: (kind: MergeKind) => void }) {
  const conversation = useQuery(conversationQuery(pull.id))
  const [isEditing, setIsEditing] = useState(false)
  // Still there when it could not be read again, which the page says above.
  const shown = shownOf(conversation)
  const mayEdit = actions.can('edit') !== undefined
  const description = shown?.description ?? ''

  return (
    <div className={styles.scroll}>
      <div className={styles.layout}>
        <section className={styles.head} aria-label="Pull request">
          {mayEdit ? (
            <EditableText
              value={pull.title}
              onCommit={(title) => void actions.run({ kind: 'edit', title })}
              label="Title"
              required
              maxLength={250}
              className={styles.title}
            />
          ) : (
            <h1 className={`${styles.title} ${styles.fixedTitle}`}>{pull.title}</h1>
          )}
          <p className={styles.facts}>
            <PullStatePill state={pull.state} />
            <span>
              {pull.author?.name ?? 'Deleted account'} opened it {ago(pull.openedAt)}
            </span>
            <LineCount pull={pull} />
          </p>
          {isEditing ? (
            <TextComposer
              autoFocus
              allowEmpty
              label="Description"
              initial={description}
              submitLabel="Save"
              base={pull.url}
              onCancel={() => setIsEditing(false)}
              onSubmit={async (next) => {
                const worked = await actions.run({ kind: 'edit', description: next })
                if (worked) setIsEditing(false)
                return worked
              }}
            />
          ) : conversation.isPending ? (
            <div className={styles.loadingText} aria-hidden="true">
              <span className={styles.placeholder} style={{ width: '92%' }} />
              <span className={styles.placeholder} style={{ width: '78%' }} />
            </div>
          ) : (
            shown && (
              <div className={styles.description}>
                {description.trim() ? <Markdown base={pull.url}>{description}</Markdown> : <p className={activityStyles.muted}>No description.</p>}
                {/* Not from an old copy: saving that would undo what others wrote since. */}
                {mayEdit && shown.asOf === null && (
                  <button type="button" className={activityStyles.replyButton} onClick={() => setIsEditing(true)}>
                    <Icon icon={PencilEdit01Icon} size={14} />
                    Edit description
                  </button>
                )}
              </div>
            )
          )}
        </section>

        <aside className={styles.side} aria-label="Pull request properties">
          <div className={styles.sideInner}>
            <PullProperties pull={pull} actions={actions} />
          </div>
        </aside>

        <section className={styles.activity} aria-labelledby="pull-activity">
          <div className={styles.activityHead}>
            <h2 id="pull-activity" className={styles.sectionTitle}>
              Conversation
            </h2>
          </div>
          {shown ? (
            <Timeline conversation={shown} pull={pull} actions={actions} />
          ) : conversation.isError ? (
            <div className={styles.failed} role="alert">
              <Icon icon={AlertCircleIcon} size={16} />
              <span>{messageOf(conversation.error, conversation.error.message)}</span>
              <Button size="sm" variant="secondary" onClick={() => void conversation.refetch()}>
                Try again
              </Button>
            </div>
          ) : (
            <p className={activityStyles.muted}>Loading…</p>
          )}
          <div className={styles.end}>
            <MergeBox pull={pull} actions={actions} onMerge={onMerge} />
            <ActingProblem pull={pull} actions={actions} />
            {actions.can('comment') && (
              <TextComposer
                label="Leave a comment"
                submitLabel="Comment"
                base={pull.url}
                onSubmit={(body) => actions.run({ kind: 'comment', body })}
              />
            )}
          </div>
        </section>
      </div>
    </div>
  )
}
