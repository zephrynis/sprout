import { AlertCircleIcon } from '@hugeicons/core-free-icons'
import { Button } from '@/components/ui/button/button'
import { EmptyState } from '@/components/ui/empty-state/empty-state'
import { Icon } from '@/components/ui/lib/icons'
import styles from './error-state.module.css'

/** In place of something that could not be loaded. */
export function ErrorState({ title, onRetry, className }: { title: string; onRetry: () => void; className?: string }) {
  return (
    <EmptyState
      className={className}
      icon={<Icon icon={AlertCircleIcon} size={20} />}
      title={title}
      description="Check your connection, then try again."
      action={
        <Button size="sm" variant="secondary" onClick={onRetry}>
          Try again
        </Button>
      }
    />
  )
}

/** The same for a part of a page, in one line. */
export function InlineError({ children, onRetry, className }: { children: string; onRetry: () => void; className?: string }) {
  return (
    <div className={[styles.inline, className].filter(Boolean).join(' ')} role="alert">
      <Icon icon={AlertCircleIcon} size={16} />
      <span>{children}</span>
      <Button size="sm" variant="secondary" onClick={onRetry}>
        Try again
      </Button>
    </div>
  )
}
