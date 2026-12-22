import { Avatar, AvatarFallback, AvatarImage } from '@/components/ui/avatar'
import { initials } from '@/lib/inbox-data'
import { cn } from '@/lib/utils'

export function PersonAvatar({
  name,
  src,
  className,
}: {
  name: string
  /** Their profile picture; initials are shown when it is missing or fails to load. */
  src?: string | null
  className?: string
}) {
  return (
    <Avatar className={cn('size-5', className)}>
      {src && <AvatarImage src={src} alt="" />}
      <AvatarFallback className="text-[9px]">{initials(name)}</AvatarFallback>
    </Avatar>
  )
}
