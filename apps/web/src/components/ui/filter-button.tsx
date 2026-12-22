import { ArrowDown01Icon } from '@hugeicons/core-free-icons'
import type { ComponentProps } from 'react'
import styles from './filter-button.module.css'
import { Icon } from './lib/icons'

/** A toolbar filter: names its property, and turns into the navy selected pill with a count once it narrows the list. */
export function FilterButton({ label, active, ...props }: { label: string; active: number } & ComponentProps<'button'>) {
  return (
    <button
      type="button"
      {...props}
      className={styles.button}
      data-active={active > 0 || undefined}
      aria-label={active > 0 ? `${label}, ${active} selected` : label}
    >
      <span>{label}</span>
      {active > 0 && <span className={styles.count}>{active}</span>}
      <Icon icon={ArrowDown01Icon} size={14} className={styles.chevron} />
    </button>
  )
}
