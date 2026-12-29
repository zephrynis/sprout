import { AlertCircleIcon, Cancel01Icon, InformationCircleIcon } from '@hugeicons/core-free-icons'
import type { ReactNode } from 'react'
import { Icon } from '@/components/ui/lib/icons'
import styles from './page-notice.module.css'

/** A line across the page, under its header: how the last action went, or that there is something newer. */
export function PageNotice({
  tone = 'info',
  action,
  onDismiss,
  children,
}: {
  tone?: 'info' | 'error'
  action?: { label: string; onClick: () => void }
  onDismiss?: () => void
  children: ReactNode
}) {
  return (
    <p role={tone === 'error' ? 'alert' : 'status'} className={styles.notice} data-tone={tone}>
      <Icon icon={tone === 'error' ? AlertCircleIcon : InformationCircleIcon} size={16} />
      <span>{children}</span>
      {action && (
        <button type="button" className={styles.action} onClick={action.onClick}>
          {action.label}
        </button>
      )}
      {onDismiss && (
        <button type="button" className={styles.dismiss} aria-label="Dismiss" onClick={onDismiss}>
          <Icon icon={Cancel01Icon} size={16} />
        </button>
      )}
    </p>
  )
}
