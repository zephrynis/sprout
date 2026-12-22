import './settings.css'
import { useLayoutEffect, useRef, type ReactNode } from 'react'
import { IconHammer } from '@tabler/icons-react'
import { NavigationButton } from '@/components/arc-app/arc-shell'
import { Icon } from '@/components/arc-v2/lib/icons'
import type { IconSvgElement } from '@hugeicons/react'
import { useLocation, Link, Outlet, type LinkProps } from '@tanstack/react-router'

export interface SettingsNavItem {
  title: string
  to: LinkProps['to']
  icon: IconSvgElement
}

export interface SettingsNavGroup {
  /** Heads the group in the sidebar. */
  label: string
  items: SettingsNavItem[]
}

export function SettingsLayout({
  title,
  subtitle,
  groups,
}: {
  /** Shown above the page, e.g. "Workspace settings". */
  title: string
  /** What the settings apply to, e.g. the workspace's name. */
  subtitle?: string
  groups: SettingsNavGroup[]
}) {
  const path = useLocation({ select: location => location.pathname })
  const nav = useRef<HTMLElement>(null)
  useLayoutEffect(() => {
    const bar = nav.current
    if (!bar) return
    const revealActive = () => bar.querySelector('[aria-current]')?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
    revealActive()
    const observer = new ResizeObserver(revealActive)
    observer.observe(bar)
    for (const tab of bar.children) observer.observe(tab)
    void document.fonts.ready.then(() => {
      if (bar.isConnected) revealActive()
    })
    return () => observer.disconnect()
  }, [path])
  return (
    <div className="arc-settings">
      <header>
        <NavigationButton />
        <h1 className="shrink-0 font-medium">{title}</h1>
        {subtitle && <span className="truncate text-muted-foreground">{subtitle}</span>}
      </header>
      <nav ref={nav} aria-label={title}>
        {groups.flatMap(group => group.items.map(item => (
          <Link key={item.title} to={item.to}>
            <Icon icon={item.icon} size={16} />{item.title}
          </Link>
        )))}
      </nav>
      <div key={path} className="flex-1 overflow-y-auto">
        <div className="settings-body">
          <Outlet />
        </div>
      </div>
    </div>
  )
}

/** One titled block of settings on a page. */
export function Section({
  title,
  description,
  action,
  children,
}: {
  title: string
  description: string
  /** A button shown beside the title, e.g. "Add provider". */
  action?: ReactNode
  children: ReactNode
}) {
  return (
    <section className="flex flex-col gap-4">
      <div className="settings-heading">
        <div className="flex flex-1 flex-col gap-1">
          <h2 className="text-base font-medium">{title}</h2>
          <p className="text-sm text-muted-foreground">{description}</p>
        </div>
        {action}
      </div>
      {children}
    </section>
  )
}

/** Class for a row in a bordered list of people, links, providers and the like. */
export const row = 'settings-row'

/** Stand-in for a settings page that has a place in the sidebar but has not been built yet. */
export function SettingsPlaceholder({ title, description }: { title: string; description: string }) {
  return (
    <Section title={title} description={description}>
      <div className="flex flex-col items-center gap-2 rounded-lg border border-dashed p-8 text-center">
        <IconHammer aria-hidden="true" className="size-5 text-muted-foreground" />
        <p className="text-sm font-medium">Not built yet</p>
        <p className="max-w-sm text-sm text-muted-foreground">
          This page has a place in the settings, but there is nothing to change here for now.
        </p>
      </div>
    </Section>
  )
}
