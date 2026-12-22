import type { ComponentProps } from 'react'
import { Input } from './input/input'
import styles from './field.module.css'

/** Arc's input for the sign-in and settings forms: an error takes the hint's place. */
export function Field({
  error,
  hint,
  hideLabel,
  ...inputProps
}: Omit<ComponentProps<typeof Input>, 'description'> & {
  hint?: string
  /** Keeps the label for screen readers only. */
  hideLabel?: boolean
}) {
  return (
    <div className={styles.field} data-label={hideLabel ? 'hidden' : undefined}>
      <Input {...inputProps} error={error} description={error ? undefined : hint} />
    </div>
  )
}
