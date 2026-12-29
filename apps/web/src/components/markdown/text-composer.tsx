import { useEffect, useRef, useState, type FormEvent, type KeyboardEvent, type ReactNode } from 'react'
import issueStyles from '@/components/issues/comment-composer.module.css'
import { Button } from '@/components/ui/button/button'
import { useAutoHeight } from '@/components/ui/use-auto-height'
import type { Member } from '@/lib/api/client'
import { Markdown } from './markdown'
import { MentionMenu } from './mention-menu'
import styles from './text-composer.module.css'

/**
 * Where Markdown is written, with a preview. What was typed stays until it has been sent: `onSubmit`
 * resolves to whether that worked. Ctrl/Cmd+Enter sends.
 */
export function TextComposer({
  label,
  initial = '',
  submitLabel,
  onSubmit,
  other,
  onCancel,
  cancelLabel = 'Cancel',
  onChange,
  autoFocus = false,
  allowEmpty = false,
  isClosed = false,
  base = null,
  breaks,
  members,
  maxLength = 60_000,
  note,
}: {
  label: string
  initial?: string
  submitLabel: string
  onSubmit: (body: string) => Promise<boolean>
  /** A second way to send it, such as adding it to a review. */
  other?: { label: string; onSubmit: (body: string) => Promise<boolean> }
  onCancel?: () => void
  cancelLabel?: string
  onChange?: (body: string) => void
  autoFocus?: boolean
  allowEmpty?: boolean
  /** There is nowhere left to send it. What was typed stays, to be copied. */
  isClosed?: boolean
  /** What links in the preview are relative to. */
  base?: string | null
  /** Whether the preview keeps single line breaks, as the text will once it is sent. */
  breaks?: boolean
  /** Who can be mentioned. */
  members?: Member[]
  maxLength?: number
  note?: ReactNode
}) {
  const [body, setBody] = useState(initial)
  const [start, setStart] = useState(initial)
  const [isPreview, setIsPreview] = useState(false)
  const [sending, setSending] = useState<'main' | 'other' | null>(null)
  const textarea = useRef<HTMLTextAreaElement>(null)
  const canSend = !isClosed && sending === null && (allowEmpty || body.trim() !== '')
  const isChanged = body.trim() !== start.trim()
  // A new value from outside replaces the old one, unless someone is changing that.
  if (initial !== start && !isChanged) {
    setStart(initial)
    setBody(initial)
  }
  const isOutdated = !isClosed && initial !== start && sending === null
  useAutoHeight(textarea, isPreview ? '' : body)

  // Inside the diff the field exists a moment before the line it belongs to makes room for it, and
  // cannot take focus until then.
  useEffect(() => {
    if (!autoFocus) return
    let frame = 0
    let tries = 0
    const focus = () => {
      textarea.current?.focus({ preventScroll: true })
      if (document.activeElement !== textarea.current && tries++ < 30) frame = requestAnimationFrame(focus)
    }
    focus()
    return () => cancelAnimationFrame(frame)
  }, [autoFocus])

  function change(next: string) {
    setBody(next)
    onChange?.(next)
  }

  async function send(which: 'main' | 'other') {
    if (!canSend) return
    setSending(which)
    const worked = await (which === 'main' ? onSubmit(body) : other!.onSubmit(body)).catch(() => false)
    setSending(null)
    if (!worked) return
    change('')
    setIsPreview(false)
  }

  function onKeyDown(event: KeyboardEvent) {
    if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) {
      event.preventDefault()
      void send('main')
    } else if (event.key === 'Escape' && onCancel && !isChanged) {
      event.preventDefault()
      event.stopPropagation()
      onCancel()
    }
  }

  return (
    <form
      data-changed={isChanged}
      className={issueStyles.composer}
      onSubmit={(event: FormEvent) => {
        event.preventDefault()
        void send('main')
      }}
      onKeyDown={onKeyDown}
    >
      {isPreview ? (
        <div className={styles.preview}>{body.trim() ? <Markdown base={base} breaks={breaks} members={members}>{body}</Markdown> : <p>Nothing to show.</p>}</div>
      ) : (
        <>
          <textarea
            ref={textarea}
            rows={2}
            value={body}
            onChange={(event) => change(event.target.value)}
            placeholder={label}
            aria-label={label}
            maxLength={maxLength}
            className={issueStyles.input}
          />
          {members && <MentionMenu field={textarea} members={members} />}
        </>
      )}
      {isOutdated && (
        <div role="status" className={styles.note}>
          This was changed while you were writing. Saving replaces the newer version.
        </div>
      )}
      {note && <div className={styles.note}>{note}</div>}
      <div className={`${issueStyles.bar} ${styles.bar}`}>
        <button type="button" className={styles.toggle} aria-pressed={isPreview} onClick={() => setIsPreview((value) => !value)}>
          {isPreview ? 'Write' : 'Preview'}
        </button>
        <span className={issueStyles.spacer} />
        {onCancel && (
          <Button type="button" variant="ghost" size="sm" className={issueStyles.button} disabled={sending !== null} onClick={onCancel}>
            {cancelLabel}
          </Button>
        )}
        {other && (
          <Button type="button" variant="secondary" size="sm" className={`${issueStyles.button} ${styles.other}`} disabled={!canSend} loading={sending === 'other'} onClick={() => void send('other')}>
            {other.label}
          </Button>
        )}
        <Button type="submit" size="sm" data-primary="" className={issueStyles.button} disabled={!canSend} loading={sending === 'main'}>
          {submitLabel}
        </Button>
      </div>
    </form>
  )
}
