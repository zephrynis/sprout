import type { UseMutationResult } from '@tanstack/react-query'
import { useRef } from 'react'
import { EditableText } from '@/components/ui/editable-text'
import styles from './row-name.module.css'

const MAX_LENGTH = 60

/** The name of something in a list, which is changed where it stands. */
export function RowName({ id, name, rename }: { id: string; name: string; rename: UseMutationResult<unknown, Error, { id: string; name: string }> }) {
  return (
    <div className="min-w-0 flex-1">
      <EditableText
        // Back to the saved name if it was refused.
        value={rename.isPending ? rename.variables.name : name}
        onCommit={(next) => rename.mutate({ id, name: next })}
        label={`Name of ${name}`}
        required
        maxLength={MAX_LENGTH}
        className={styles.name}
      />
    </div>
  )
}

/**
 * The name of something that is being added: saved on Enter or when focus leaves it. Escape closes it, and so does
 * leaving it empty or with a name that was refused, which `defaultValue` can be.
 */
export function NewRowName({
  label,
  defaultValue,
  readOnly,
  onSave,
  onClose,
}: {
  label: string
  defaultValue?: string
  readOnly?: boolean
  onSave: (name: string, field: HTMLInputElement) => void
  onClose: () => void
}) {
  const tried = useRef(defaultValue)
  function save(field: HTMLInputElement) {
    const name = field.value.trim()
    if (!name) return onClose()
    if (readOnly) return
    tried.current = name
    onSave(name, field)
  }
  return (
    <input
      autoFocus
      maxLength={MAX_LENGTH}
      autoComplete="off"
      placeholder="Name"
      aria-label={label}
      defaultValue={defaultValue}
      readOnly={readOnly}
      className={styles.newName}
      onBlur={({ currentTarget: field }) => {
        if (!readOnly && field.value.trim() === tried.current) onClose()
        else save(field)
      }}
      onKeyDown={({ key, currentTarget: field }) => {
        if (key === 'Enter') return save(field)
        if (key !== 'Escape') return
        field.value = ''
        field.blur()
      }}
    />
  )
}
