import { PencilEdit01Icon } from '@hugeicons/core-free-icons'
import { useQuery } from '@tanstack/react-query'
import { useState } from 'react'
import activityStyles from '@/components/issues/issue-activity.module.css'
import { Markdown } from '@/components/markdown/markdown'
import { TextComposer } from '@/components/markdown/text-composer'
import { DetailFacts, DetailLayout, DetailSection, Placeholder, detailTitle } from '@/components/page/detail-page'
import { EditableText } from '@/components/ui/editable-text'
import { InlineError } from '@/components/ui/error-state'
import { Icon } from '@/components/ui/lib/icons'
import { messageOf } from '@/lib/api/client'
import { type PullRequest, type PullRequestSummary, conversationQuery } from '@/lib/api/pull-requests'
import { ago } from '@/lib/dates'
import { ActingProblem } from './acting-as'
import { MergeBox } from './merge-box'
import type { MergeKind } from './merge-dialog'
import { LineCount, PullStatePill } from './pull-meta'
import { PullProperties } from './pull-properties'
import styles from './pull-request-page.module.css'
import { Timeline } from './timeline'
import type { PullActions } from './use-pull'

export function PullFacts({ pull }: { pull: PullRequestSummary }) {
  return (
    <DetailFacts>
      <PullStatePill state={pull.state} />
      <span>
        {pull.author?.name ?? 'Deleted account'} opened it {ago(pull.openedAt)}
      </span>
      <LineCount pull={pull} />
    </DetailFacts>
  )
}

/** What it is about, what people say, and how far it is. */
export function Overview({ pull, actions, onMerge }: { pull: PullRequest; actions: PullActions; onMerge: (kind: MergeKind) => void }) {
  const conversation = useQuery(conversationQuery(pull.id))
  const [isEditing, setIsEditing] = useState(false)
  const mayEdit = actions.can('edit') !== undefined
  const description = conversation.data?.description ?? ''

  return (
    <DetailLayout
      label="Pull request"
      side={<PullProperties pull={pull} actions={actions} />}
      head={
        <>
          {mayEdit ? (
            <EditableText
              value={pull.title}
              onCommit={(title) => void actions.run({ kind: 'edit', title })}
              label="Title"
              required
              maxLength={250}
              className={detailTitle}
            />
          ) : (
            <h1 className={detailTitle}>{pull.title}</h1>
          )}
          <PullFacts pull={pull} />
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
              <Placeholder width="92%" />
              <Placeholder width="78%" />
            </div>
          ) : (
            conversation.isSuccess && (
              <div className={styles.description}>
                {description.trim() ? <Markdown base={pull.url}>{description}</Markdown> : <p className={activityStyles.muted}>No description.</p>}
                {mayEdit && (
                  <button type="button" className={activityStyles.replyButton} onClick={() => setIsEditing(true)}>
                    <Icon icon={PencilEdit01Icon} size={14} />
                    Edit description
                  </button>
                )}
              </div>
            )
          )}
        </>
      }
    >
      <DetailSection id="pull-activity" title="Conversation">
        {conversation.isError ? (
          <InlineError onRetry={() => void conversation.refetch()}>{messageOf(conversation.error, conversation.error.message)}</InlineError>
        ) : conversation.isSuccess ? (
          <Timeline conversation={conversation.data} pull={pull} actions={actions} />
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
      </DetailSection>
    </DetailLayout>
  )
}
