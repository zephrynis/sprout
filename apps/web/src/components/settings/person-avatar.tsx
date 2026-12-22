import { Avatar } from '@/components/ui/avatar/avatar'
import styles from './person-avatar.module.css'

/** Someone's picture, or their initials. Their name is always written beside it, so it is hidden from screen readers. */
export function PersonAvatar({
  name,
  src,
  large = false,
}: {
  name: string
  /** Their profile picture; initials are shown when it is missing or fails to load. */
  src?: string | null
  large?: boolean
}) {
  return <Avatar name={name} src={src ?? undefined} size="sm" aria-hidden="true" className={large ? styles.large : styles.small} />
}
