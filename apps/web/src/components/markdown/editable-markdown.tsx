import { PencilEdit01Icon } from '@hugeicons/core-free-icons'
import { useState } from 'react'
import activityStyles from '@/components/issues/issue-activity.module.css'
import { Icon } from '@/components/ui/lib/icons'
import { ReadMore } from '@/components/ui/read-more'
import styles from './editable-markdown.module.css'
import type { DescriptionEditorProps } from './editor/description-editor'
import { isHostile } from './is-hostile'
import { Markdown } from './markdown'
import { DescriptionEditor } from './rich-text'
import { TextComposer } from './text-composer'

/** For text that nothing but a plain field can take. */
function PlainDescription({ value, onSave, maxLength }: DescriptionEditorProps) {
  const [isEditing, setIsEditing] = useState(false)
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
          if (next !== value) await onSave(next, value)
          setIsEditing(false)
          return true
        }}
      />
    )
  }
  return (
    <div className={styles.view}>
      <Markdown breaks>{value}</Markdown>
      <button type="button" className={activityStyles.replyButton} onClick={() => setIsEditing(true)}>
        <Icon icon={PencilEdit01Icon} size={14} />
        Edit description
      </button>
    </div>
  )
}

/** A description that can be changed where it stands. */
export function EditableMarkdown({ startsShort = false, ...props }: DescriptionEditorProps & { /** Shows only the start of a long one, for a page that is mostly about what comes after it. */ startsShort?: boolean }) {
  const { value, members } = props
  if (isHostile(value)) return <PlainDescription {...props} />
  const editor = <DescriptionEditor {...props} fallback={<Markdown breaks members={members}>{value}</Markdown>} />
  return startsShort ? (
    <div className={styles.short}>
      <ReadMore>{editor}</ReadMore>
    </div>
  ) : (
    <div className={styles.editor}>{editor}</div>
  )
}
