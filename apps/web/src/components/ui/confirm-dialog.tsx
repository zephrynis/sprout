import type { ReactNode } from 'react'
import { Button } from '@/components/ui/button/button'
import { Dialog, DialogContent } from '@/components/ui/dialog/dialog'
import styles from './confirm-dialog.module.css'

/**
 * Asks before something that cannot be undone, or not easily. It stays open until whoever shows it closes it,
 * and cannot be left while `isPending`, so that nobody misses how it ended.
 */
export function ConfirmDialog({
  open = true,
  onClose,
  title,
  description,
  children,
  error,
  confirmLabel,
  cancelLabel = 'Cancel',
  isPrimary = false,
  isPending = false,
  isDisabled = false,
  onConfirm,
}: {
  open?: boolean
  onClose: () => void
  title: string
  description: string
  children?: ReactNode
  /** Why the last try did not work. */
  error?: string | false | null
  confirmLabel: string
  cancelLabel?: string
  /** For what takes nothing away, and so does not need the colour of danger. */
  isPrimary?: boolean
  isPending?: boolean
  isDisabled?: boolean
  onConfirm: () => void
}) {
  return (
    <Dialog open={open} onOpenChange={(next) => !next && !isPending && onClose()}>
      <DialogContent title={title} description={description} className={styles.dialog}>
        {children}
        {error && (
          <p role="alert" className={styles.error}>
            {error}
          </p>
        )}
        <div className={styles.actions}>
          <Button type="button" variant="ghost" size="sm" disabled={isPending} onClick={onClose}>
            {cancelLabel}
          </Button>
          <Button
            type="button"
            variant={isPrimary ? 'primary' : 'danger'}
            data-primary={isPrimary ? '' : undefined}
            size="sm"
            loading={isPending}
            disabled={isDisabled}
            onClick={onConfirm}
          >
            {confirmLabel}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  )
}
