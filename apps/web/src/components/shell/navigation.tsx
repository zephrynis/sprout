import { Menu01Icon } from '@hugeicons/core-free-icons'
import { createContext, useContext } from 'react'
import { Icon } from '@/components/ui/lib/icons'

const Navigation = createContext<(() => void) | null>(null)

/** Gives the pages inside the shell the way to open its drawer. */
export const NavigationProvider = Navigation.Provider

/** Opens the sidebar's drawer. Only there on phones, where the sidebar itself is not, and not on public pages, which have none. */
export function NavigationButton() {
  const open = useContext(Navigation)
  if (!open) return null
  return (
    <button
      type="button"
      aria-label="Open navigation"
      className="-ml-2 grid size-10 shrink-0 place-items-center rounded-lg text-(--text-secondary) active:bg-muted md:hidden"
      onClick={open}
    >
      <Icon icon={Menu01Icon} size={18} />
    </button>
  )
}
