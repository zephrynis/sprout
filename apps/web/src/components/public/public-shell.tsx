import { AlertCircleIcon, Search01Icon } from '@hugeicons/core-free-icons'
import type { ReactNode } from 'react'
import { CanOpenFiles } from '@/components/markdown/media'
import { Button } from '@/components/ui/button/button'
import { EmptyState } from '@/components/ui/empty-state/empty-state'
import { Icon } from '@/components/ui/lib/icons'
import { ApiError, NotFoundError } from '@/lib/api/client'
import styles from './public-shell.module.css'

/** Around every public page. These are read without an account, so nothing in here may ask for more than `/api/public` gives. */
export function PublicShell({ children }: { children: ReactNode }) {
  return (
    <CanOpenFiles value={false}>
      <div className={styles.shell}>{children}</div>
    </CanOpenFiles>
  )
}

/** Shown when there is nothing to read. Whether it exists but is private is not told. */
export function PublicProblem({ error, onRetry, className }: { error: Error; onRetry: () => void; className?: string }) {
  const missing = error instanceof NotFoundError
  const tooMany = error instanceof ApiError && error.status === 429
  return (
    <EmptyState
      className={className}
      icon={<Icon icon={missing ? Search01Icon : AlertCircleIcon} size={20} />}
      title={missing ? 'Nothing public here' : 'This page could not be loaded'}
      description={
        missing
          ? 'It may no longer be shared, or the link may be wrong.'
          : tooMany
            ? 'Too many pages were opened from your network. Try again in a minute.'
            : 'Check your connection, then try again.'
      }
      action={
        missing ? undefined : (
          <Button size="sm" variant="secondary" onClick={onRetry}>
            Try again
          </Button>
        )
      }
    />
  )
}
