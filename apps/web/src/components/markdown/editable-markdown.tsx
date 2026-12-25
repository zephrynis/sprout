import { PencilEdit01Icon, PlusSignIcon } from '@hugeicons/core-free-icons'
import { useState } from 'react'
import activityStyles from '@/components/issues/issue-activity.module.css'
import { Icon } from '@/components/ui/lib/icons'
import styles from './editable-markdown.module.css'
import { Markdown } from './markdown'
import { TextComposer } from './text-composer'

/** A description: rendered, with a button that swaps it for a field. What was typed stays there if saving fails. */
export function EditableMarkdown({ value, onSave, maxLength }: { value: string; onSave: (value: string) => Promise<unknown>; maxLength: number }) {
  const [isEditing, setIsEditing] = useState(false)
  const isEmpty = value.trim() === ''

  if (isEditing) {
    return (
      <TextComposer
        autoFocus
        allowEmpty
        breaks
        label="Description"
        initial={value}
        submitLabel="Save"
        maxLength={maxLength}
        onCancel={() => setIsEditing(false)}
        onSubmit={async (text) => {
          const next = text.trimEnd()
          if (next !== value) await onSave(next)
          setIsEditing(false)
          return true
        }}
      />
    )
  }
  return (
    <div className={styles.view}>
      {!isEmpty && <Markdown breaks>{value}</Markdown>}
      <button type="button" className={activityStyles.replyButton} onClick={() => setIsEditing(true)}>
        <Icon icon={isEmpty ? PlusSignIcon : PencilEdit01Icon} size={14} />
        {isEmpty ? 'Add a description' : 'Edit description'}
      </button>
    </div>
  )
}
