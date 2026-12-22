import type { ComponentProps } from 'react'
import { Button } from '@/components/ui/button/button'
import styles from './settings-button.module.css'

/** Arc's button in the settings pages' compact size. `compact` is for the actions at the end of a list row. */
export function SettingsButton({
  variant = 'secondary',
  compact = false,
  className,
  ...props
}: Omit<ComponentProps<typeof Button>, 'size'> & { compact?: boolean }) {
  return (
    <Button
      size="sm"
      variant={variant}
      data-variant={variant}
      data-compact={compact || undefined}
      className={[styles.button, className].filter(Boolean).join(' ')}
      {...props}
    />
  )
}
