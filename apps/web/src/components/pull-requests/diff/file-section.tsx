import { ArrowDown01Icon, ArrowRight01Icon, ArrowUpRight01Icon, Comment01Icon, Copy01Icon, MoreHorizontalIcon } from '@hugeicons/core-free-icons'
import { useQueryClient } from '@tanstack/react-query'
import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { ActionItem, ActionMenu } from '@/components/inbox/action-menu'
import { Markdown } from '@/components/markdown/markdown'
import { TextComposer } from '@/components/markdown/text-composer'
import { Checkbox } from '@/components/ui/checkbox/checkbox'
import { Icon } from '@/components/ui/lib/icons'
import { type ChangedFile, type PullRequest, type PullThread, pullApi } from '@/lib/api/pull-requests'
import { copyText } from '@/lib/copy-text'
import type { PendingComment, useReviewDraft } from '../review-draft'
import { ThreadCard } from '../thread-card'
import type { PullActions } from '../use-pull'
import { CodeDiff, type LineNote, type LineRange } from './code-diff'
import styles from './diff-tab.module.css'
import { linesIn, toFileDiff, undoPatch } from './patch'

/** Code is only drawn once it is nearly in view, which keeps pull requests with many files quick to open. */
function useNearView(isOpen: boolean) {
  const element = useRef<HTMLDivElement>(null)
  const [isNear, setIsNear] = useState(false)
  useEffect(() => {
    const node = element.current
    // A folded file has nothing to draw yet.
    if (isNear || !isOpen || !node) return
    const observer = new IntersectionObserver((entries) => entries.some(({ isIntersecting }) => isIntersecting) && setIsNear(true), {
      // The margin only counts for the element that scrolls.
      root: node.closest('[data-diff-scroller]'),
      rootMargin: '900px 0px',
    })
    observer.observe(node)
    return () => observer.disconnect()
  }, [isNear, isOpen])
  return { element, isNear }
}

/** A comment that waits for the review it belongs to. */
function PendingCard({ comment, pull, review }: { comment: PendingComment; pull: PullRequest; review: ReturnType<typeof useReviewDraft> }) {
  const [isEditing, setIsEditing] = useState(false)
  if (isEditing) {
    return (
      <TextComposer
        autoFocus
        label="Comment"
        initial={comment.body}
        submitLabel="Save"
        base={pull.url}
        onCancel={() => setIsEditing(false)}
        onSubmit={(body) => {
          review.change(comment.id, body)
          setIsEditing(false)
          return Promise.resolve(true)
        }}
      />
    )
  }
  return (
    <article className={styles.pending} aria-label="Comment waiting for your review">
      <p className={styles.pendingLabel}>Sent with your review. Only you can see it until then.</p>
      <Markdown base={pull.url}>{comment.body}</Markdown>
      <p className={styles.pendingActions}>
        <button type="button" onClick={() => setIsEditing(true)}>
          Edit
        </button>
        <button type="button" onClick={() => review.remove(comment.id)}>
          Remove
        </button>
      </p>
    </article>
  )
}

export const FileSection = memo(function FileSection({
  file,
  pull,
  headSha,
  threads,
  actions,
  review,
  isSplit,
  isOpen,
  onToggle,
  onReviewed,
}: {
  file: ChangedFile
  pull: PullRequest
  headSha: string
  threads: PullThread[]
  actions: PullActions
  review: ReturnType<typeof useReviewDraft>
  isSplit: boolean
  isOpen: boolean
  onToggle: (path: string) => void
  onReviewed: (file: ChangedFile, reviewed: boolean) => void
}) {
  const queryClient = useQueryClient()
  const { element, isNear } = useNearView(isOpen)
  const [writing, setWriting] = useState<LineRange | null>(null)
  const fileDiff = useMemo(() => (isNear && isOpen ? toFileDiff(file) : null), [file, isNear, isOpen])
  const lines = useMemo(() => linesIn(file.patch), [file.patch])
  const canComment = actions.can('review') !== undefined && !actions.hasNewCommits
  const multiLine = actions.abilities?.multiLine ?? false
  const pending = review.draft.comments.filter((comment) => comment.path === file.path)

  const select = useCallback(
    (range: LineRange) => {
      if (!lines[range.side].has(range.line)) return
      const start = multiLine && range.startLine && lines[range.side].has(range.startLine) ? { startLine: range.startLine } : {}
      setWriting({ side: range.side, line: range.line, ...start })
    },
    [lines, multiLine],
  )
  const { id } = pull
  const { path, patch, status } = file
  const loadWhole = useCallback(async () => {
    const { contents } = await queryClient.fetchQuery({
      queryKey: ['pull-requests', 'contents', id, headSha, path],
      queryFn: () => pullApi.fileContents(id, path, headSha),
      staleTime: Infinity,
      retry: false,
    })
    return { new: contents, old: undoPatch(contents, patch!) }
  }, [queryClient, id, headSha, path, patch])

  // Comments whose lines are not shown here: the code has moved on, or they are outside the changes.
  const isShown = (thread: PullThread) => thread.line !== null && lines[thread.side].has(thread.line)
  const homeless = threads.filter((thread) => !isShown(thread))
  const notes: LineNote[] = [
    ...threads.filter(isShown).map((thread) => ({
      key: thread.id,
      side: thread.side,
      line: thread.line!,
      content: <ThreadCard thread={thread} pull={pull} actions={actions} />,
    })),
    ...pending
      .filter((comment) => lines[comment.side].has(comment.line))
      .map((comment) => ({
        key: comment.id,
        side: comment.side,
        line: comment.line,
        content: <PendingCard comment={comment} pull={pull} review={review} />,
      })),
    ...(writing
      ? [
          {
            key: 'writing',
            side: writing.side,
            line: writing.line,
            content: (
              <TextComposer
                key={`${writing.side}-${writing.line}`}
                autoFocus
                label={writing.startLine ? `Comment on lines ${writing.startLine} to ${writing.line}` : `Comment on line ${writing.line}`}
                submitLabel="Add to review"
                base={pull.url}
                onCancel={() => setWriting(null)}
                onSubmit={(body) => {
                  review.add({ path, ...writing, body }, headSha)
                  setWriting(null)
                  return Promise.resolve(true)
                }}
                other={{
                  label: 'Comment now',
                  onSubmit: async (body) => {
                    const worked = await actions.run({ kind: 'review', verdict: 'comment', body: '', comments: [{ path, ...writing, body }] })
                    if (worked) setWriting(null)
                    return worked
                  },
                }}
              />
            ),
          },
        ]
      : []),
  ]

  const slash = path.lastIndexOf('/') + 1
  const count = threads.length + pending.length
  const patchLines = patch === null ? 0 : patch.split('\n').length
  return (
    <section className={styles.file} data-file={path} aria-label={path}>
      <header className={styles.fileHead}>
        <button type="button" className={styles.fileFold} aria-expanded={isOpen} aria-label={`${isOpen ? 'Fold' : 'Unfold'} ${path}`} onClick={() => onToggle(path)}>
          <Icon icon={isOpen ? ArrowDown01Icon : ArrowRight01Icon} size={16} />
        </button>
        <button type="button" className={styles.fileName} title={file.previousPath ? `${file.previousPath} → ${path}` : path} onClick={() => onToggle(path)}>
          <span className={styles.folder}>{path.slice(0, slash)}</span>
          <span className={styles.base}>{path.slice(slash)}</span>
        </button>
        {status !== 'modified' && <span className={styles.status}>{{ added: 'New', removed: 'Deleted', renamed: 'Renamed' }[status]}</span>}
        <span className={styles.counts}>
          <span data-sign="+">+{file.additions}</span>
          <span data-sign="-">−{file.deletions}</span>
        </span>
        {count > 0 && (
          <span className={styles.comments} title={`${count} ${count === 1 ? 'thread' : 'threads'}`}>
            <Icon icon={Comment01Icon} size={14} />
            {count}
          </span>
        )}
        <label className={styles.reviewed}>
          <Checkbox aria-label={`Reviewed ${path}`} checked={file.reviewed} onCheckedChange={(on) => onReviewed(file, on === true)} />
          <span>Reviewed</span>
        </label>
        <ActionMenu
          label="File actions"
          trigger={
            <button type="button" className={styles.fileMore} aria-label={`Actions for ${path}`}>
              <Icon icon={MoreHorizontalIcon} size={16} />
            </button>
          }
        >
          <ActionItem icon={<Icon icon={Copy01Icon} size={16} />} onSelect={() => void copyText(path)}>
            Copy path
          </ActionItem>
          {pull.url && (
            <ActionItem icon={<Icon icon={ArrowUpRight01Icon} size={16} />} onSelect={() => window.open(pull.url!, '_blank', 'noopener,noreferrer')}>
              Open on {pull.integration.name}
            </ActionItem>
          )}
        </ActionMenu>
      </header>
      {isOpen && (
        <div ref={element} className={styles.fileBody} style={isNear ? undefined : { minHeight: Math.min(patchLines * 20, 4000) }}>
          {homeless.length > 0 && (
            <div className={styles.homeless}>
              {homeless.map((thread) => (
                <ThreadCard
                  key={thread.id}
                  thread={thread}
                  pull={pull}
                  actions={actions}
                  place={<span>{thread.line === null ? 'On an earlier version' : `Line ${thread.line}, outside these changes`}</span>}
                />
              ))}
            </div>
          )}
          {patch === null ? (
            <p className={styles.noPatch}>
              {file.additions + file.deletions > 0 ? 'These changes are too large to show here.' : status === 'renamed' ? 'Renamed without changes.' : 'Not text, or nothing to show.'}{' '}
              {pull.url && (
                <a href={pull.url} target="_blank" rel="noreferrer">
                  See it on {pull.integration.name}
                </a>
              )}
            </p>
          ) : (
            fileDiff && (
              <CodeDiff
                fileDiff={fileDiff}
                isSplit={isSplit && status !== 'added' && status !== 'removed'}
                notes={notes}
                selected={writing}
                onSelect={canComment ? select : undefined}
                loadWhole={status === 'modified' || status === 'renamed' ? loadWhole : undefined}
              />
            )
          )}
        </div>
      )}
    </section>
  )
})
