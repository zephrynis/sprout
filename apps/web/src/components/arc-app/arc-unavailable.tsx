import type { IconSvgElement } from '@hugeicons/react'
import type { ReactNode } from 'react'
import { EmptyState } from '@/components/arc-v2/empty-state/empty-state'
import { Icon } from '@/components/arc-v2/lib/icons'
import styles from './arc-unavailable.module.css'

/**
 * Compact panel for a page Sprout has no content or options for yet. It says what is true today and links to
 * the page that covers the need, so nobody is left at a dead end. Used by team pages and account settings.
 */
export function Unavailable({
  icon,
  title,
  description,
  action,
}: {
  icon: IconSvgElement
  title: string
  description: string
  /** A link, as a button, to where the person can go instead. */
  action: ReactNode
}) {
  return (
    <div className={styles.panel}>
      <EmptyState icon={<Icon icon={icon} size={20} />} title={title} description={description} action={action} />
    </div>
  )
}
