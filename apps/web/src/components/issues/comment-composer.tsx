import { Attachment01Icon, Cancel01Icon } from '@hugeicons/core-free-icons'
import { useEffect, useRef, useState, type ChangeEvent, type FormEvent, type KeyboardEvent } from 'react'
import { RichText, type RichTextHandle } from '@/components/markdown/rich-text'
import { Button } from '@/components/ui/button/button'
import { Icon } from '@/components/ui/lib/icons'
import { Tooltip } from '@/components/ui/tooltip/tooltip'
import { MAX_ATTACHMENTS, MAX_ATTACHMENT_BYTES, type Member } from '@/lib/api/client'
import { showFailure } from '@/lib/toasts'
import { AttachmentChip } from './attachments'
import attachmentStyles from './attachments.module.css'
import styles from './comment-composer.module.css'
import { dropUnsent, keepUnsent, useUnsent } from './unsent-comments'

/**
 * Where a comment or reply is written: one box that grows with the text, with attach and send underneath.
 * Ctrl/Cmd+Enter sends; plain Enter adds a line. What could not be sent comes back.
 */
export function CommentComposer({
  about,
  issueId,
  onSubmit,
  placeholder = 'Leave a comment',
  submitLabel = 'Comment',
  autoFocus = false,
  isPublic = false,
  members,
  onCancel,
}: {
  /** Id of the issue, or of the comment this replies to. */
  about: string
  issueId: string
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
  const [isBlank, setBlank] = useState(true)
  const [files, setFiles] = useState<File[]>([])
  /** What the editor starts with, if it has not been drawn yet. */
  const [start, setStart] = useState('')
  const [isWaiting, setWaiting] = useState(false)
  const editor = useRef<RichTextHandle>(null)
  const fileInput = useRef<HTMLInputElement>(null)
  const isEmpty = isBlank && files.length === 0
  const isTooMuch = files.length > MAX_ATTACHMENTS || files.some((file) => file.size > MAX_ATTACHMENT_BYTES)

  const isCancelled = useRef(false)
  const latestFiles = useRef(files)
  useEffect(() => {
    latestFiles.current = files
  })

  // It goes before what was typed since.
  const unsent = useUnsent(about)
  useEffect(() => {
    if (!unsent) return
    const { body, files } = unsent
    if (editor.current) editor.current.prepend(body)
    else setStart(body)
    if (body) setBlank(false)
    setFiles((current) => [...files, ...current])
    dropUnsent(about)
  }, [about, unsent])

  function addFiles(event: ChangeEvent<HTMLInputElement>) {
    const picked = Array.from(event.target.files ?? [])
    if (editor.current) editor.current.addFiles(picked)
    // Without the editor there is no text yet to put them in.
    else setFiles((current) => [...current, ...picked])
    // Picking the same file again must still fire a change.
    event.target.value = ''
  }

  async function submit(event?: FormEvent) {
    event?.preventDefault()
    if (isEmpty || isTooMuch || isWaiting) return
    if (editor.current?.hasFailures()) return showFailure('A file could not be uploaded. Try it again or take it out of the text first.')
    // The page can be left while files are on their way.
    const written = editor.current
    if (written?.hasUploads()) {
      setWaiting(true)
      const haveArrived = await written.uploaded()
      setWaiting(false)
      if (isCancelled.current) return
      if (!haveArrived) {
        if (!editor.current) keepUnsent(about, { body: written.markdown(), files: latestFiles.current })
        return
      }
    }
    const body = written?.markdown() ?? ''
    const files = latestFiles.current
    if (body === '' && files.length === 0) return
    // Rather than drawing another one, so that the next key goes there too.
    editor.current?.clear()
    setBlank(true)
    setFiles([])
    onSubmit(body, files).catch(() => keepUnsent(about, { body, files }))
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
    <form className={styles.composer} data-changed={!isEmpty} onSubmit={submit} onKeyDownCapture={onKeyDown}>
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
      <RichText
        ref={editor}
        label={placeholder}
        placeholder={placeholder}
        initial={start}
        autoFocus={autoFocus}
        members={members}
        issueId={issueId}
        onOtherFiles={(others) => setFiles((current) => [...current, ...others])}
        onChange={() => setBlank(editor.current?.isEmpty() ?? true)}
        className={styles.input}
      />
      {isPublic && <p className={styles.note}>Anyone on the internet can read this.</p>}
      <div className={styles.bar}>
        <input ref={fileInput} type="file" multiple hidden tabIndex={-1} onChange={addFiles} />
        <Tooltip content="Attach files">
          <button
            type="button"
            className={styles.iconButton}
            aria-label="Attach files"
            onClick={() => fileInput.current?.click()}
          >
            <Icon icon={Attachment01Icon} size={16} />
          </button>
        </Tooltip>
        <span className={styles.spacer} />
        {onCancel && (
          <Button
            type="button"
            variant="ghost"
            size="sm"
            className={styles.button}
            onClick={() => {
              isCancelled.current = true
              onCancel()
            }}
          >
            Cancel
          </Button>
        )}
        <Button type="submit" size="sm" data-primary="" className={styles.button} disabled={isEmpty} loading={isWaiting}>
          {submitLabel}
        </Button>
      </div>
    </form>
  )
}
