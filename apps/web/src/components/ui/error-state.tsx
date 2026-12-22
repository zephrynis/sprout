import { AlertCircleIcon } from '@hugeicons/core-free-icons'
import { Icon } from '@/components/ui/lib/icons'
import { Button } from '@/components/ui/button/button'
import { EmptyState } from '@/components/ui/empty-state/empty-state'

export function ErrorState({ title = 'Team could not be loaded', onRetry }: { title?: string; onRetry: () => void }) {
  return (
    <EmptyState
      icon={<Icon icon={AlertCircleIcon} size={20} />}
      title={title}
      description="Check your connection and try again."
      action={<Button size="sm" data-primary="" onClick={onRetry}>Try again</Button>}
    />
  )
}
