import { Search01Icon } from '@hugeicons/core-free-icons'
import { ButtonLink } from '@/components/ui/button-link'
import { EmptyState } from '@/components/ui/empty-state/empty-state'
import { Icon } from '@/components/ui/lib/icons'
import styles from './standalone.module.css'

export function NotFound() {
  return (
    <div className={styles.page}>
      <EmptyState
        icon={<Icon icon={Search01Icon} size={20} />}
        title="Page not found"
        description="This page does not exist, or its address has changed."
        action={
          <ButtonLink data-primary to="/">
            Go to inbox
          </ButtonLink>
        }
      />
    </div>
  )
}
