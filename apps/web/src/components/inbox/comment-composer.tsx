import { IconPaperclip, IconSend2Filled, IconX } from '@tabler/icons-react'
import {
  useLayoutEffect,
  useRef,
  useState,
  type ChangeEvent,
  type FormEvent,
  type KeyboardEvent,
} from 'react'
import { Button } from '@/components/ui/button'
import type { Attachment } from '@/lib/inbox-data'
import { AttachmentChip } from './detail-parts'

/**
 * A box for writing a new comment: one line tall until the text needs more room.
 * Submits with the send button or Ctrl/Cmd+Enter; plain Enter adds a line.
 */
export function CommentComposer({
  onSubmit,
  placeholder = 'Leave a comment',
  autoFocus = false,
}: {
  onSubmit: (body: string, attachments: Attachment[]) => void
  placeholder?: string
  autoFocus?: boolean
}) {
  const [body, setBody] = useState('')
  const [files, setFiles] = useState<File[]>([])
  const textarea = useRef<HTMLTextAreaElement>(null)
  const fileInput = useRef<HTMLInputElement>(null)
  const trimmed = body.trim()
  const canSend = trimmed !== '' || files.length > 0

  // Fit the height to the text. Reset to auto first so the box can also shrink.
  useLayoutEffect(() => {
    const element = textarea.current
    if (!element) return
    element.style.height = 'auto'
    element.style.height = `${element.scrollHeight}px`
  }, [body])

  function addFiles(event: ChangeEvent<HTMLInputElement>) {
    const picked = Array.from(event.target.files ?? [])
    setFiles((current) => [...current, ...picked])
    // Clear the input so picking the same file again still fires a change event.
    event.target.value = ''
  }

  function submit(event?: FormEvent) {
    event?.preventDefault()
    if (!canSend) return
    onSubmit(
      trimmed,
      files.map((file) => ({ name: file.name, size: file.size })),
    )
    setBody('')
    setFiles([])
  }

  function submitOnModEnter(event: KeyboardEvent) {
    if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) {
      event.preventDefault()
      submit()
    }
  }

  return (
    <form
      onSubmit={submit}
      // Clicking the padding should still put the cursor in the field.
      onClick={() => textarea.current?.focus()}
      className="flex cursor-text flex-col gap-1.5 rounded-xl border bg-muted/30 p-1.5 pl-3 transition-colors focus-within:border-ring"
    >
      {files.length > 0 && (
        <ul aria-label="Attachments" className="flex flex-wrap gap-1.5 pt-1">
          {files.map((file, index) => (
            // The same file can be attached twice, so the name alone is not a unique key.
            <li key={`${file.name}-${index}`}>
              <AttachmentChip attachment={file}>
                <button
                  type="button"
                  aria-label={`Remove ${file.name}`}
                  onClick={() => setFiles((current) => current.filter((_, i) => i !== index))}
                  className="-mr-1 rounded-sm text-muted-foreground outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
                >
                  <IconX className="size-3.5" />
                </button>
              </AttachmentChip>
            </li>
          ))}
        </ul>
      )}
      <div className="flex items-end gap-1">
        <textarea
          ref={textarea}
          rows={1}
          value={body}
          onChange={(event) => setBody(event.target.value)}
          onKeyDown={submitOnModEnter}
          placeholder={placeholder}
          autoFocus={autoFocus}
          aria-label="Comment"
          className="max-h-48 min-w-0 flex-1 resize-none self-center bg-transparent py-1 text-sm leading-5 outline-none placeholder:text-muted-foreground"
        />
        <input
          ref={fileInput}
          type="file"
          multiple
          onChange={addFiles}
          // The visible button below opens the picker; keep the raw input out of the way.
          className="hidden"
          tabIndex={-1}
        />
        <Button
          type="button"
          variant="ghost"
          size="icon-sm"
          aria-label="Attach files"
          onClick={() => fileInput.current?.click()}
          className="text-muted-foreground"
        >
          <IconPaperclip />
        </Button>
        <Button type="submit" size="icon-sm" aria-label="Send comment" disabled={!canSend}>
          <IconSend2Filled />
        </Button>
      </div>
    </form>
  )
}
