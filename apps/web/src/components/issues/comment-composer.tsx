import { Attachment01Icon, Cancel01Icon } from '@hugeicons/core-free-icons'
import { useRef, useState, type ChangeEvent, type FormEvent, type KeyboardEvent } from 'react'
import { MentionMenu } from '@/components/markdown/mention-menu'
import { Button } from '@/components/ui/button/button'
import { Icon } from '@/components/ui/lib/icons'
import { Tooltip } from '@/components/ui/tooltip/tooltip'
import { useAutoHeight } from '@/components/ui/use-auto-height'
import { MAX_ATTACHMENTS, MAX_ATTACHMENT_BYTES, type Member } from '@/lib/api/client'
import { AttachmentChip } from './attachments'
import attachmentStyles from './attachments.module.css'
import styles from './comment-composer.module.css'

/**
 * Where a comment or reply is written: one box that grows with the text, with attach and send underneath.
 * What was written stays until it has been sent, which is when `onSubmit` resolves.
 * Ctrl/Cmd+Enter sends; plain Enter adds a line.
 */
export function CommentComposer({
  onSubmit,
  placeholder = 'Leave a comment',
  submitLabel = 'Comment',
  autoFocus = false,
  isPublic = false,
  members,
  onCancel,
}: {
  onSubmit: (body: string, files: File[]) => Promise<unknown>
  placeholder?: string
  submitLabel?: string
  autoFocus?: boolean
  /** Says that anyone on the internet can read what is written here. */
  isPublic?: boolean
  /** Who can be mentioned. */
  members?: Member[]
  /** Shows a Cancel button (for replies); Escape also cancels while nothing has been written. */
  onCancel?: () => void
}) {
  const [body, setBody] = useState('')
  const [files, setFiles] = useState<File[]>([])
  const [isSending, setIsSending] = useState(false)
  const textarea = useRef<HTMLTextAreaElement>(null)
  const fileInput = useRef<HTMLInputElement>(null)
  const trimmed = body.trim()
  const isEmpty = trimmed === '' && files.length === 0
  const isTooMuch = files.length > MAX_ATTACHMENTS || files.some((file) => file.size > MAX_ATTACHMENT_BYTES)
  const canSend = !isEmpty && !isSending && !isTooMuch

  useAutoHeight(textarea, body)

  function addFiles(event: ChangeEvent<HTMLInputElement>) {
    const picked = Array.from(event.target.files ?? [])
    setFiles((current) => [...current, ...picked])
    // Picking the same file again must still fire a change.
    event.target.value = ''
  }

  async function submit(event?: FormEvent) {
    event?.preventDefault()
    if (!canSend) return
    setIsSending(true)
    const sent = await onSubmit(trimmed, files).then(
      () => true,
      () => false,
    )
    setIsSending(false)
    if (!sent) return
    setBody('')
    setFiles([])
  }

  function onKeyDown(event: KeyboardEvent) {
    if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) {
      event.preventDefault()
      void submit()
    } else if (event.key === 'Escape' && onCancel && isEmpty) {
      event.preventDefault()
      onCancel()
    }
  }

  return (
    <form className={styles.composer} onSubmit={(event) => void submit(event)} onKeyDown={onKeyDown}>
      {files.length > 0 && (
        <ul className={`${attachmentStyles.list} ${styles.files}`} aria-label="Files to attach">
          {files.map((file, index) => (
            // The same file can be attached twice, so the name alone is not a unique key.
            <li key={`${file.name}-${index}`}>
              <AttachmentChip attachment={file}>
                <button
                  type="button"
                  className={attachmentStyles.remove}
                  aria-label={`Remove ${file.name}`}
                  disabled={isSending}
                  onClick={() => setFiles((current) => current.filter((_, other) => other !== index))}
                >
                  <Icon icon={Cancel01Icon} size={14} />
                </button>
              </AttachmentChip>
            </li>
          ))}
        </ul>
      )}
      {isTooMuch && (
        <p role="alert" className={styles.problem}>
          A comment can have up to {MAX_ATTACHMENTS} files of at most {MAX_ATTACHMENT_BYTES / 1024 / 1024} MB each.
        </p>
      )}
      <textarea
        ref={textarea}
        rows={2}
        value={body}
        onChange={(event) => setBody(event.target.value)}
        placeholder={placeholder}
        autoFocus={autoFocus}
        aria-label={placeholder}
        readOnly={isSending}
        className={styles.input}
      />
      {members && <MentionMenu field={textarea} members={members} />}
      {isPublic && <p className={styles.note}>Anyone on the internet can read this.</p>}
      <div className={styles.bar}>
        <input ref={fileInput} type="file" multiple hidden tabIndex={-1} onChange={addFiles} />
        <Tooltip content="Attach files">
          <button
            type="button"
            className={styles.iconButton}
            aria-label="Attach files"
            disabled={isSending}
            onClick={() => fileInput.current?.click()}
          >
            <Icon icon={Attachment01Icon} size={16} />
          </button>
        </Tooltip>
        <span className={styles.spacer} />
        {onCancel && (
          <Button type="button" variant="ghost" size="sm" className={styles.button} disabled={isSending} onClick={onCancel}>
            Cancel
          </Button>
        )}
        <Button type="submit" size="sm" data-primary="" className={styles.button} disabled={!canSend} loading={isSending}>
          {submitLabel}
        </Button>
      </div>
    </form>
  )
}
