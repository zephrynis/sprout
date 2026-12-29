import type { ComponentProps, ReactNode } from 'react'
import styles from './property.module.css'

/** A titled block of the properties column. `id` ties the heading to the block. */
export function PropertySection({ id, title, children }: { id: string; title: string; children: ReactNode }) {
  return (
    <section className={styles.section} aria-labelledby={id}>
      <h2 id={id} className={styles.heading}>
        {title}
      </h2>
      {children}
    </section>
  )
}

export function PropertyList({ className, children }: { className?: string; children: ReactNode }) {
  return <dl className={[styles.list, className].filter(Boolean).join(' ')}>{children}</dl>
}

/** One labelled property; the value is usually a button that opens a menu. */
export function Property({ label, children, align, ...row }: { label: string; align?: 'top' } & ComponentProps<'div'>) {
  return (
    <div {...row} className={styles.row} data-align={align}>
      <dt className={styles.label}>{label}</dt>
      <dd className={styles.value}>{children}</dd>
    </div>
  )
}
