import { UserLock01Icon } from '@hugeicons/core-free-icons'
import type { ReactNode } from 'react'
import { ButtonLink } from '@/components/ui/button-link'
import { EmptyState } from '@/components/ui/empty-state/empty-state'
import { Icon } from '@/components/ui/lib/icons'
import { useIsGuest } from '@/lib/session'
import { NavigationButton } from './navigation'

/** Around pages about repositories and agents, which the API refuses to guests. Nothing in Sprout leads them there. */
export function NotForGuests({ children }: { children: ReactNode }) {
  if (!useIsGuest()) return children
  return (
    <>
      <div className="pl-4 md:hidden"><NavigationButton /></div>
      <EmptyState
        className="m-auto"
        icon={<Icon icon={UserLock01Icon} size={20} />}
        title="Not available to guests"
        description="Guests of a workspace can work with the issues of their teams, but not with repositories or agents."
        action={
          <ButtonLink data-primary to="/inbox">
            Go to inbox
          </ButtonLink>
        }
      />
    </>
  )
}
