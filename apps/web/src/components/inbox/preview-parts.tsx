import { ArrowLeft01Icon, type Mail01Icon } from '@hugeicons/core-free-icons'
import type { ReactNode } from 'react'
import { Avatar } from '@/components/ui/avatar/avatar'
import { KeyHint } from '@/components/ui/keys'
import { Icon } from '@/components/ui/lib/icons'
import { Tooltip } from '@/components/ui/tooltip/tooltip'
import { timeInWords } from '@/lib/api/client'
import type { ShortcutId } from '@/lib/shortcuts'
import styles from './issue-preview.module.css'

/** A quiet square icon button with a tooltip, for the preview's top bar. */
export function BarButton({ label, icon, shortcut, onClick }: { label: string; icon: typeof Mail01Icon; shortcut: ShortcutId; onClick: () => void }) {
  return (
    <Tooltip content={<KeyHint id={shortcut}>{label}</KeyHint>}>
      <button type="button" className={styles.iconButton} aria-label={label} onClick={onClick}>
        <Icon icon={icon} size={16} />
      </button>
    </Tooltip>
  )
}

export function PreviewBar({ onBack, children, actions }: { onBack: () => void; children: ReactNode; actions: ReactNode }) {
  return (
    <div className={styles.previewBar}>
      <button type="button" className={styles.back} onClick={onBack} aria-label="Back to inbox">
        <Icon icon={ArrowLeft01Icon} size={16} />
        <span>Inbox</span>
      </button>
      <div className={styles.previewCrumb}>{children}</div>
      <div className={styles.previewActions}>{actions}</div>
    </div>
  )
}

export function EventHeader({ actor, verb, time }: { actor: string; verb: string; time: string }) {
  return (
    <div className={styles.event}>
      <Avatar name={actor} size="sm" className={styles.eventAvatar} />
      <p className={styles.eventText}>
        <span className={styles.eventActor}>{actor}</span> {verb}
        <span className={styles.eventTime}> · {timeInWords(time)}</span>
      </p>
    </div>
  )
}
