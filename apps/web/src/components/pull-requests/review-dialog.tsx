import { Cancel01Icon } from '@hugeicons/core-free-icons'
import { useState } from 'react'
import { Button } from '@/components/ui/button/button'
import { Dialog, DialogContent } from '@/components/ui/dialog/dialog'
import formStyles from '@/components/ui/form-dialog.module.css'
import { Icon } from '@/components/ui/lib/icons'
import SegmentedControl from '@/components/ui/segmented-control/segmented-control'
import { Textarea } from '@/components/ui/textarea/textarea'
import { AccountChanged } from './acting-as'
import mergeStyles from './merge-dialog.module.css'
import styles from './review-dialog.module.css'
import type { useReviewDraft } from './review-draft'
import { type PullActions, useShownAccount } from './use-pull'

type Verdict = 'comment' | 'approve' | 'request_changes'

/** Finishes a review: a verdict, some words, and the line comments that were waiting for it. */
export function ReviewDialog({
  open,
  onClose,
  actions,
  review,
}: {
  open: boolean
  onClose: () => void
  actions: PullActions
  review: ReturnType<typeof useReviewDraft>
}) {
  const [verdict, setVerdict] = useState<Verdict>('comment')
  const { body, comments } = review.draft
  const { account, changedTo } = useShownAccount(actions.acting?.account, open)
  const verdicts = [
    { value: 'comment', label: 'Comment' },
    ...(actions.can('approve') ? [{ value: 'approve', label: 'Approve' }] : []),
    ...(actions.can('request_changes') ? [{ value: 'request_changes', label: 'Request changes' }] : []),
  ]
  const chosen = verdicts.some(({ value }) => value === verdict) ? verdict : 'comment'
  const isStale = comments.some(({ headSha }) => headSha !== actions.seenSha)
  const canSend = account !== null && !changedTo && !actions.isBusy && !actions.hasNewCommits && (chosen === 'approve' || body.trim() !== '' || comments.length > 0)

  async function send() {
    const worked = await actions.run(
      {
        kind: 'review',
        verdict: chosen,
        body,
        comments: comments.map(({ path, side, line, startLine, body: text }) => ({ path, side, line, ...(startLine ? { startLine } : {}), body: text })),
      },
      account,
    )
    if (!worked) return
    review.clear()
    setVerdict('comment')
    onClose()
  }

  return (
    <Dialog open={open} onOpenChange={(next) => !next && onClose()}>
      <DialogContent
        className={formStyles.dialog}
        title="Review"
        description={`As ${account?.name ?? 'you'}, about commit ${actions.seenSha.slice(0, 7)}.`}
      >
        <form
          className={formStyles.form}
          onSubmit={(event) => {
            event.preventDefault()
            if (canSend) void send()
          }}
        >
          {verdicts.length > 1 && (
            <SegmentedControl label="Verdict" fullWidth options={verdicts} value={chosen} onValueChange={(value) => setVerdict(value as Verdict)} />
          )}
          <Textarea
            label={chosen === 'approve' ? 'Comment (optional)' : 'Comment'}
            rows={5}
            maxLength={60_000}
            placeholder="Markdown works."
            value={body}
            onChange={(event) => review.setBody(event.target.value)}
          />
          {comments.length > 0 && (
            <section className={styles.waiting} aria-label="Comments on lines">
              <h3>
                {comments.length} {comments.length === 1 ? 'comment' : 'comments'} on lines
              </h3>
              <ul>
                {comments.map((comment) => (
                  <li key={comment.id}>
                    <span className={styles.place}>
                      {comment.path}:{comment.line}
                    </span>
                    <span className={styles.text}>{comment.body}</span>
                    <button
                      type="button"
                      aria-label={`Remove the comment on ${comment.path} line ${comment.line}`}
                      onClick={() => review.remove(comment.id)}
                    >
                      <Icon icon={Cancel01Icon} size={14} />
                    </button>
                  </li>
                ))}
              </ul>
            </section>
          )}
          {isStale && (
            <p className={mergeStyles.note}>Some of these were written before the newest commits. Check that they are still on the right lines.</p>
          )}
          {actions.hasNewCommits && (
            <p className={mergeStyles.note}>New commits have arrived since you opened this. Close this and look at them first.</p>
          )}
          <AccountChanged from={account} to={changedTo} />
          {!changedTo && actions.notice?.tone === 'error' && (
            <p role="alert" className="text-sm text-destructive">
              {actions.notice.text}
            </p>
          )}
          <div className={formStyles.footer}>
            <Button type="button" variant="ghost" size="sm" onClick={onClose}>
              Not yet
            </Button>
            <Button type="submit" size="sm" data-primary="" disabled={!canSend} loading={actions.busyWith === 'review'}>
              {chosen === 'approve' ? 'Approve' : chosen === 'request_changes' ? 'Request changes' : 'Send comments'}
            </Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  )
}
