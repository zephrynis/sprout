import { AlertCircleIcon } from '@hugeicons/core-free-icons'
import { Icon } from '@/components/arc-v2/lib/icons'
import { Button } from '@/components/arc-v2/button/button'
import { EmptyState } from '@/components/arc-v2/empty-state/empty-state'

export function ErrorState({ title = 'Team could not be loaded', onRetry }: { title?: string; onRetry: () => void }) {
  return (
    <EmptyState
      icon={<Icon icon={AlertCircleIcon} size={20} />}
      title={title}
      description="Check your connection and try again."
      action={<Button size="sm" data-arc-primary="" onClick={onRetry}>Try again</Button>}
    />
  )
}
