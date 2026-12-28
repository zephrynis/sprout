import { Globe02Icon } from '@hugeicons/core-free-icons'
import { Badge } from '@/components/ui/badge/badge'
import { Icon } from '@/components/ui/lib/icons'

export function PublicBadge() {
  return (
    <Badge tone="info" size="sm" pill icon={<Icon icon={Globe02Icon} size={14} />} title="Anyone on the internet can read this" className="flex-none">
      Public
    </Badge>
  )
}
