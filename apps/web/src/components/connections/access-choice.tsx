import SegmentedControl from '@/components/ui/segmented-control/segmented-control'
import type { ConnectionAccess } from '@/lib/api/client'
import styles from './connections.module.css'

const EXPLAINED: Record<ConnectionAccess, string> = {
  act: 'You can comment, review and merge from Sprout. It does so only when you press a button, and it shows as you.',
  identify: 'Sprout knows which pull requests are yours or wait for you, and tells you about them. It never changes anything.',
}

/** What someone's own account is connected for. */
export function AccessChoice({ value, onChange, note }: { value: ConnectionAccess; onChange: (value: ConnectionAccess) => void; note?: string }) {
  return (
    <div className="flex flex-col gap-2">
      <SegmentedControl
        label="What it is for"
        fullWidth
        options={[
          { value: 'act', label: 'Read and act' },
          { value: 'identify', label: 'Only say who I am' },
        ]}
        value={value}
        onValueChange={(next) => onChange(next as ConnectionAccess)}
      />
      <p className={styles.note}>
        {EXPLAINED[value]} {note}
      </p>
    </div>
  )
}
