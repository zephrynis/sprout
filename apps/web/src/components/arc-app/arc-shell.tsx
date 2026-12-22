import { MotionConfig } from 'motion/react'
import { Menu01Icon } from '@hugeicons/core-free-icons'
import { Icon } from '@/components/arc-v2/lib/icons'
import { useLocation } from '@tanstack/react-router'
import { createContext, useContext, useEffect, useLayoutEffect, useState, type ReactNode } from 'react'
import { Drawer, DrawerContent } from '@/components/arc-v2/drawer/drawer'
import '@/components/arc-v2/foundation-v2.scoped.css'
import './arc-app.css'
import { ArcSidebar, type ArcNavKey } from './arc-sidebar'
import styles from './arc-shell.module.css'

/**
 * Turns on Arc's tokens for the whole document while an Arc screen is shown, so layers that portal to <body>
 * (menus, tooltips, the drawer, dialogs) get them too. Sprout itself never uses these attributes.
 */
function useArcDocument() {
  useLayoutEffect(() => {
    const root = document.documentElement
    const previousTheme = root.getAttribute('data-theme')
    root.setAttribute('data-arc-v2', '')
    root.setAttribute('data-theme', 'dark')
    return () => {
      root.removeAttribute('data-arc-v2')
      if (previousTheme === null) root.removeAttribute('data-theme')
      else root.setAttribute('data-theme', previousTheme)
    }
  }, [])
}

const Navigation = createContext<() => void>(() => {})
export const useOpenNavigation = () => useContext(Navigation)

const COLLAPSED_KEY = 'sprout.arc.sidebar.collapsed'

/** Full-screen Arc app layout: a sidebar on the page background and the screen in an inset panel. On phones the sidebar moves into a drawer. */
export function ArcShell({
  active,
  children,
}: {
  active: ArcNavKey | undefined
  children: ReactNode
}) {
  useArcDocument()
  const [navOpen, setNavOpen] = useState(false)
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
        <ArcSidebar active={active} collapsed={collapsed} onToggleCollapsed={() => setCollapsed((value) => !value)} />
      </aside>
      <main className={styles.panel}>
        {!active && (
          <button aria-label="Open navigation" className="self-start p-3 md:hidden" onClick={() => setNavOpen(true)}>
            <Icon icon={Menu01Icon} size={18} />
          </button>
        )}
        <Navigation.Provider value={() => setNavOpen(true)}>
          <MotionConfig reducedMotion="user">
            <div className={styles.screen} key={path}>{children}</div>
          </MotionConfig>
        </Navigation.Provider>
      </main>

      <Drawer open={navOpen} onOpenChange={setNavOpen}>
        <DrawerContent title="Navigation" side="left" className={styles.drawer}>
          <ArcSidebar active={active} onNavigate={() => setNavOpen(false)} />
        </DrawerContent>
      </Drawer>
    </div>
  )
}
