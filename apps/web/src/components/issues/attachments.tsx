import { File01Icon } from '@hugeicons/core-free-icons'
import type { ReactNode } from 'react'
import { Icon } from '@/components/ui/lib/icons'
import type { Attachment } from '@/lib/types'
import styles from './attachments.module.css'

function formatSize(bytes: number) {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
}

/** A file's name and size. `children` is for a trailing control, such as a remove button. */
export function AttachmentChip({ attachment, children }: { attachment: Pick<Attachment, 'name' | 'size'>; children?: ReactNode }) {
  return (
    <span className={styles.chip}>
      <Icon icon={File01Icon} size={14} className={styles.icon} />
      <span className={styles.name}>{attachment.name}</span>
      <span className={styles.size}>{formatSize(attachment.size)}</span>
      {children}
    </span>
  )
}

export function AttachmentList({ attachments, className }: { attachments: Attachment[] | undefined; className?: string }) {
  if (!attachments?.length) return null
  return (
    <ul className={[styles.list, className].filter(Boolean).join(' ')} aria-label="Attachments">
      {attachments.map((attachment, index) => (
        <li key={`${attachment.name}-${index}`}>
          {attachment.url ? (
            <a href={attachment.url} target="_blank" rel="noopener" className={styles.link}>
              <AttachmentChip attachment={attachment} />
            </a>
          ) : (
            <AttachmentChip attachment={attachment} />
          )}
        </li>
      ))}
    </ul>
  )
}
