import { Button } from '@/components/arc-v2/button/button'
import { EmptyState } from '@/components/arc-v2/empty-state/empty-state'

export function ErrorState({ title = 'Team could not be loaded', onRetry }: { title?: string; onRetry: () => void }) {
  return (
    <EmptyState
      title={title}
      description="Check your connection and try again."
      action={<Button size="sm" data-arc-primary="" onClick={onRetry}>Try again</Button>}
    />
  )
}
