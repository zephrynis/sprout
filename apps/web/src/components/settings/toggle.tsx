import { Checkbox } from '@/components/ui/checkbox/checkbox'
import styles from './toggle.module.css'

/** A checkbox with a label and a line of explanation, laid out as a row. */
export function Toggle({
  label,
  description,
  checked,
  disabled,
  onChange,
}: {
  label: string
  description: string
  checked: boolean
  disabled?: boolean
  onChange: (checked: boolean) => void
}) {
  return (
    <div className={styles.toggle}>
      <Checkbox
        label={label}
        description={description}
        checked={checked}
        disabled={disabled}
        onCheckedChange={(value) => onChange(value === true)}
      />
    </div>
  )
}
