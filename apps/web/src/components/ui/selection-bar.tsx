import { Cancel01Icon } from '@hugeicons/core-free-icons'
import type { ReactNode } from 'react'
import { Icon } from './lib/icons'
import styles from './selection-bar.module.css'

/** Selects a row. It shows while the row around it has `data-active` or `data-selected`; the list hears of the click. */
export const RowCheck = ({ label, checked }: { label: string; checked: boolean }) => (
  <input type="checkbox" readOnly checked={checked} aria-label={label} className={styles.check} />
)

/** What can be done to the rows that are selected, over the end of their list. */
export function SelectionBar({ label, count, onClear, children }: { label: string; count: number; onClear: () => void; children: ReactNode }) {
  return (
    <div className={styles.dock}>
      <div className={styles.bar} role="toolbar" aria-label={label}>
        <span className={styles.count} aria-live="polite">
          {count} selected
        </span>
        {children}
        <button type="button" aria-label="Clear selection" className={styles.clear} onClick={onClear}>
          <Icon icon={Cancel01Icon} size={16} />
        </button>
      </div>
    </div>
  )
}
