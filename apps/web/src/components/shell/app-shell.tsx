import { CreateTeamDialog } from '@/components/teams/create-team-dialog'
import { MotionConfig } from 'motion/react'
import { Menu01Icon } from '@hugeicons/core-free-icons'
import { Icon } from '@/components/ui/lib/icons'
import { useLocation } from '@tanstack/react-router'
import { createContext, useContext, useEffect, useState, type ReactNode } from 'react'
import { Drawer, DrawerContent } from '@/components/ui/drawer/drawer'
import { Sidebar, type NavKey } from './sidebar'
import styles from './app-shell.module.css'

const Navigation = createContext<() => void>(() => {})
export const useOpenNavigation = () => useContext(Navigation)

export function NavigationButton() {
  const open = useOpenNavigation()
  return (
    <button aria-label="Open navigation" className="-ml-2 grid size-10 shrink-0 place-items-center md:hidden" onClick={open}>
      <Icon icon={Menu01Icon} size={18} />
    </button>
  )
}

const COLLAPSED_KEY = 'sprout.arc.sidebar.collapsed'

/** The full-screen app layout: a sidebar on the page background and the screen in an inset panel. On phones the sidebar moves into a drawer. */
export function AppShell({
  active,
  children,
}: {
  active: NavKey | undefined
  children: ReactNode
}) {
  const [navOpen, setNavOpen] = useState(false)
  const [creating, setCreating] = useState(false)
  function createTeam() {
    setNavOpen(false)
    setCreating(true)
  }
  const [collapsed, setCollapsed] = useState(
    () => typeof window !== 'undefined' && window.localStorage.getItem(COLLAPSED_KEY) === '1',
  )

  useEffect(() => {
    window.localStorage.setItem(COLLAPSED_KEY, collapsed ? '1' : '0')
  }, [collapsed])

  const path = useLocation({ select: location => location.pathname })
  useEffect(() => setNavOpen(false), [path])
  useEffect(() => {
    function toggle(event: KeyboardEvent) {
      if ((event.metaKey || event.ctrlKey) && event.key === 'b') {
        event.preventDefault()
        if (matchMedia('(max-width: 767px)').matches) setNavOpen(value => !value)
        else setCollapsed(value => !value)
      }
    }
    window.addEventListener('keydown', toggle)
    return () => window.removeEventListener('keydown', toggle)
  }, [])

  return (
    <div className={styles.shell} data-collapsed={collapsed || undefined}>
      <aside className={styles.sidebar} aria-label="Sidebar">
        <Sidebar onCreateTeam={createTeam} active={active} collapsed={collapsed} onToggleCollapsed={() => setCollapsed((value) => !value)} />
      </aside>
      <main className={styles.panel}>
        <Navigation.Provider value={() => setNavOpen(true)}>
          <MotionConfig reducedMotion="user">
            <div className={styles.screen} key={active ? path : path.split('/')[1]}>{children}</div>
          </MotionConfig>
        </Navigation.Provider>
      </main>

      <Drawer open={navOpen} onOpenChange={setNavOpen}>
        <DrawerContent title="Navigation" side="left" className={styles.drawer}>
          <Sidebar onCreateTeam={createTeam} active={active} onNavigate={() => setNavOpen(false)} />
        </DrawerContent>
      </Drawer>
      <CreateTeamDialog open={creating} onOpenChange={setCreating} />
    </div>
  )
}
