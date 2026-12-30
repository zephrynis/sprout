import { preloadRichText } from '@/components/markdown/rich-text'
import { CloudOffIcon } from '@hugeicons/core-free-icons'
import { AppCommands } from '@/components/commands/app-commands'
import { issueAddressIn } from '@/components/issues/opened-issue'
import { RefusedIssueDialog } from '@/components/issues/refused-issue'
import { useKeyAsAddress, useOpenedIssue } from '@/components/issues/use-opened-issue'
import { CreateTeamDialog } from '@/components/teams/create-team-dialog'
import { MotionConfig } from 'motion/react'
import { useLocation, useMatches } from '@tanstack/react-router'
import { useEffect, useState, type ReactNode } from 'react'
import { Drawer, DrawerContent } from '@/components/ui/drawer/drawer'
import { Icon } from '@/components/ui/lib/icons'
import { Toasts } from '@/components/ui/toasts'
import { hasUnsavedText, unsavedTexts, uploading } from '@/lib/has-draft'
import { useShortcut } from '@/lib/shortcuts'
import { useSyncStatus } from '@/lib/sync'
import { NavigationProvider } from './navigation'
import { Sidebar, type NavKey } from './sidebar'
import styles from './app-shell.module.css'

const COLLAPSED_KEY = 'sprout.sidebar.collapsed'

/** Says that what is on the screen can be old, and why. */
function OfflineBar() {
  const { state, error } = useSyncStatus()
  return (
    <div role="status">
      {state === 'ready' && error && (
        <p className={styles.offline}>
          <Icon icon={CloudOffIcon} size={16} />
          {error.message} What you see may be out of date.
        </p>
      )}
    </div>
  )
}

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

  // Once there is nothing better to do. Safari has no way to tell.
  useEffect(() => {
    const timer = window.setTimeout(preloadRichText, 1500)
    return () => window.clearTimeout(timer)
  }, [])

  useEffect(() => {
    const ask = (event: BeforeUnloadEvent) => (hasUnsavedText() || unsavedTexts.size + uploading.size > 0) && event.preventDefault()
    window.addEventListener('beforeunload', ask)
    return () => window.removeEventListener('beforeunload', ask)
  }, [])

  // Browsers open a file that is dropped beside where it was meant to go, in place of the app.
  useEffect(() => {
    const ignore = (event: DragEvent) => {
      if (event.dataTransfer?.types.includes('Files') && !(event.target as Element).closest?.('input')) event.preventDefault()
    }
    window.addEventListener('dragover', ignore)
    window.addEventListener('drop', ignore)
    return () => {
      window.removeEventListener('dragover', ignore)
      window.removeEventListener('drop', ignore)
    }
  }, [])

  const path = useLocation({ select: location => location.pathname })
  // The page on the screen, which stays until the next one can be shown.
  const shownPath = useMatches({ select: matches => matches.at(-1)?.pathname ?? '' })
  const issue = useOpenedIssue(issueAddressIn(shownPath))
  useKeyAsAddress(issue, path)
  useEffect(() => setNavOpen(false), [path])
  useShortcut(
    'sidebar',
    () => {
      if (matchMedia('(max-width: 767px)').matches) setNavOpen((value) => !value)
      else setCollapsed((value) => !value)
    },
    { isGlobal: true },
  )

  return (
    <div className={styles.shell} data-collapsed={collapsed || undefined}>
      <aside className={styles.sidebar} aria-label="Sidebar">
        <Sidebar onCreateTeam={createTeam} active={active} collapsed={collapsed} onToggleCollapsed={() => setCollapsed((value) => !value)} />
      </aside>
      <main className={styles.panel}>
        <NavigationProvider value={() => setNavOpen(true)}>
          <MotionConfig reducedMotion="user">
            <div className={styles.screen} key={issue.address ? issue.screen : active ? shownPath : shownPath.split('/')[1]}>{children}</div>
          </MotionConfig>
        </NavigationProvider>
        <OfflineBar />
      </main>

      <Drawer open={navOpen} onOpenChange={setNavOpen}>
        <DrawerContent title="Navigation" side="left" className={styles.drawer}>
          <Sidebar onCreateTeam={createTeam} active={active} onNavigate={() => setNavOpen(false)} />
        </DrawerContent>
      </Drawer>
      <AppCommands />
      <CreateTeamDialog open={creating} onOpenChange={setCreating} />
      <RefusedIssueDialog openedId={issue.id} />
      <MotionConfig reducedMotion="user">
        <Toasts />
      </MotionConfig>
    </div>
  )
}
