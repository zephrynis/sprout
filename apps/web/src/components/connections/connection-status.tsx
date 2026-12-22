import { Badge, type BadgeTone } from '@/components/ui/badge/badge'
import type { Connection, ConnectionSummary } from '@/lib/api/client'

const DAY = 24 * 60 * 60_000
/** How long before a token ends to start saying so. */
const WARN_DAYS = 14

const STATUS: Record<ConnectionSummary['status'], { label: string; tone: BadgeTone }> = {
  active: { label: 'Connected', tone: 'success' },
  failing: { label: 'Not responding', tone: 'warning' },
  expired: { label: 'Needs reconnecting', tone: 'danger' },
}

/** Whole days until a token ends, if that is soon. */
export function daysLeft(expiresAt: string | null | undefined) {
  if (!expiresAt) return null
  const days = Math.ceil((new Date(expiresAt).getTime() - Date.now()) / DAY)
  return days <= WARN_DAYS ? Math.max(0, days) : null
}

export function ConnectionStatus({ connection }: { connection: ConnectionSummary & Partial<Connection> }) {
  const days = connection.status === 'active' ? daysLeft(connection.expiresAt) : null
  const { label, tone } = !connection.integration.enabled
    ? { label: 'Turned off', tone: 'neutral' as const }
    : days === null
      ? STATUS[connection.status]
      : { label: days === 0 ? 'Expires today' : `Expires in ${days} day${days === 1 ? '' : 's'}`, tone: 'warning' as const }
  return (
    <Badge tone={tone} size="sm" dot pill>
      {label}
    </Badge>
  )
}
