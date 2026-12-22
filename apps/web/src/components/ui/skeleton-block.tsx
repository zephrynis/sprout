import { Skeleton } from './skeleton/skeleton'
import styles from './skeleton-block.module.css'

/** Arc's loading placeholder as one solid block, for content whose lines are not known yet. Size it with `className`. */
export function SkeletonBlock({ label, className }: { label: string; className?: string }) {
  return (
    <div className={className}>
      <Skeleton lines={1} label={label} className={styles.block} />
    </div>
  )
}
