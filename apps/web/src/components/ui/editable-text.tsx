import { useRef, useState } from 'react'
import styles from './editable-text.module.css'
import { useAutoHeight } from './use-auto-height'

/** A title that can be edited where it stands: it grows with its text, and saves on Enter or when focus leaves it. Escape reverts. */
export function EditableText({
  value,
  onCommit,
  label,
  required = false,
  maxLength,
  className,
}: {
  value: string
  /** May answer with a promise. If that is broken, the text goes back to the saved value. */
  onCommit: (value: string) => unknown
  label: string
  /** An emptied required field goes back to its saved value instead of saving. */
  required?: boolean
  maxLength?: number
  className?: string
}) {
  const [draft, setDraft] = useState(value)
  const [committed, setCommitted] = useState(value)
  const element = useRef<HTMLTextAreaElement>(null)

  // A new value from outside replaces the draft, unless someone is typing another one.
  if (value !== committed) {
    setCommitted(value)
    if (draft === committed) setDraft(value)
  }

  useAutoHeight(element, draft)

  function commit() {
    const next = draft.trim()
    if (required && !next) return setDraft(value)
    setDraft(next)
    if (next === value) return
    Promise.resolve(onCommit(next)).catch(() => setDraft((current) => (current === next ? value : current)))
  }

  return (
    <textarea
      ref={element}
      rows={1}
      value={draft}
      maxLength={maxLength}
      onChange={(event) => setDraft(event.target.value.replace(/\n/g, ' '))}
      onBlur={commit}
      onKeyDown={(event) => {
        if (event.key === 'Escape') {
          setDraft(value)
          const target = event.currentTarget
          requestAnimationFrame(() => target.blur())
        } else if (event.key === 'Enter') {
          event.preventDefault()
          event.currentTarget.blur()
        }
      }}
      aria-label={label}
      spellCheck
      className={[styles.editable, className].filter(Boolean).join(' ')}
    />
  )
}
