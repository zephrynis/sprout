import { IconAlertTriangleFilled, type Icon } from '@tabler/icons-react'
import type { ReactNode } from 'react'
import { Button } from '@/components/ui/button'
import { cn } from '@/lib/utils'

/** Centred message for a page or panel that has nothing to show. */
export function EmptyState({
  icon: IconComponent,
  title,
  description,
  action,
  className,
}: {
  icon?: Icon
  title: string
  description?: string
  /** Usually a button for the obvious next step. */
  action?: ReactNode
  className?: string
}) {
  return (
    <div
      className={cn(
        'flex flex-1 flex-col items-center justify-center gap-2 p-6 text-center',
        className,
      )}
    >
      {IconComponent && <IconComponent aria-hidden="true" className="mb-1 size-8 text-muted-foreground" />}
      <p className="text-sm font-medium">{title}</p>
      {description && <p className="max-w-sm text-sm text-muted-foreground">{description}</p>}
      {action && <div className="mt-2">{action}</div>}
    </div>
  )
}

/** Centred message for a request that failed, with a way to try again. */
export function ErrorState({
  title = 'Something went wrong',
  description = 'This could not be loaded. Check your connection and try again.',
  onRetry,
  className,
}: {
  title?: string
  description?: string
  onRetry?: () => void
  className?: string
}) {
  return (
    <div role="alert" className={cn('flex flex-1', className)}>
      <EmptyState
        icon={IconAlertTriangleFilled}
        title={title}
        description={description}
        action={
          onRetry && (
            <Button variant="outline" size="sm" onClick={onRetry}>
              Try again
            </Button>
          )
        }
      />
    </div>
  )
}

/** The bar at the top of a page, under the app-wide bar. */
export function PageHeader({ children }: { children: ReactNode }) {
  return (
    <header className="flex h-12 shrink-0 items-center gap-2 border-b px-4 text-sm">{children}</header>
  )
}
