import { useRef, useState } from 'react'
import styles from './editable-text.module.css'
import { useAutoHeight } from './use-auto-height'

/** A text field without chrome that grows with its content and saves when focus leaves it. Escape reverts. */
export function EditableText({
  value,
  onCommit,
  label,
  placeholder,
  multiline = false,
  required = false,
  maxLength,
  className,
}: {
  value: string
  onCommit: (value: string) => void
  label: string
  placeholder?: string
  /** Whether Enter adds a line (true) or saves (false). Ctrl/Cmd+Enter always saves. */
  multiline?: boolean
  /** An emptied required field goes back to its saved value instead of saving. */
  required?: boolean
  maxLength?: number
  className?: string
}) {
  const [draft, setDraft] = useState(value)
  const [committed, setCommitted] = useState(value)
  const element = useRef<HTMLTextAreaElement>(null)

  // A new value from outside (a server response, a failed save rolling back) replaces the draft.
  if (value !== committed) {
    setCommitted(value)
    setDraft(value)
  }

  useAutoHeight(element, draft)

  function commit() {
    const next = multiline ? draft.replace(/\s+$/, '') : draft.trim()
    if (required && !next) return setDraft(value)
    if (next !== value) onCommit(next)
  }

  return (
    <textarea
      ref={element}
      rows={1}
      value={draft}
      maxLength={maxLength}
      onChange={(event) => setDraft(multiline ? event.target.value : event.target.value.replace(/\n/g, ' '))}
      onBlur={commit}
      onKeyDown={(event) => {
        if (event.key === 'Escape') {
          setDraft(value)
          const target = event.currentTarget
          requestAnimationFrame(() => target.blur())
        } else if (event.key === 'Enter' && (!multiline || event.metaKey || event.ctrlKey)) {
          event.preventDefault()
          event.currentTarget.blur()
        }
      }}
      aria-label={label}
      placeholder={placeholder}
      spellCheck
      className={[styles.editable, className].filter(Boolean).join(' ')}
    />
  )
}
