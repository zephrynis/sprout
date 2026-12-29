import './settings.css'
import type { ReactNode } from 'react'
import { NavigationButton } from '@/components/shell/navigation'
import { Unavailable } from '@/components/ui/unavailable'
import { ButtonLink } from '@/components/ui/button-link'
import { Icon } from '@/components/ui/lib/icons'
import { Select } from '@/components/ui/select/select'
import { usePageTitle } from '@/hooks/use-page-title'
import type { IconSvgElement } from '@hugeicons/react'
import { useLocation, useNavigate, Link, Outlet, type LinkProps } from '@tanstack/react-router'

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

/** More tabs than this do not fit a phone, so narrow screens get a picker instead of a row that runs off the edge. */
const MAX_NARROW_TABS = 3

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
  const navigate = useNavigate()
  const items = groups.flatMap(group => group.items)
  const hasPicker = items.length > MAX_NARROW_TABS
  const current = items.find(item => item.to === path)
  usePageTitle(current ? `${current.title} · ${title}` : title)
  return (
    <div className="settings">
      <header>
        <NavigationButton />
        <h1 className="shrink-0 font-medium">{title}</h1>
        {subtitle && <span className="truncate text-muted-foreground">{subtitle}</span>}
      </header>
      {/* Only one of these two shows at a time; settings.css picks by the width available. */}
      <nav aria-label={title} data-has-picker={hasPicker || undefined}>
        {items.map(item => (
          <Link key={item.title} to={item.to}>
            <Icon icon={item.icon} size={16} />{item.title}
          </Link>
        ))}
      </nav>
      {hasPicker && (
        <div className="settings-picker">
          <Select
            label="Settings section"
            value={current?.to ?? ''}
            onValueChange={to => void navigate({ to })}
            options={items.map(item => ({ value: item.to ?? '', label: item.title, icon: <Icon icon={item.icon} size={16} /> }))}
          />
        </div>
      )}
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
  description?: string
  /** A button shown beside the title, e.g. "Add provider". */
  action?: ReactNode
  children: ReactNode
}) {
  return (
    <section className="flex flex-col gap-4">
      <div className="settings-heading">
        <div className="flex flex-1 flex-col gap-1">
          <h2 className="text-base font-medium">{title}</h2>
          {description && <p className="text-sm text-muted-foreground">{description}</p>}
        </div>
        {action}
      </div>
      {children}
    </section>
  )
}

/** Class for a row in a bordered list of people, links, providers and the like. */
export const row = 'settings-row'

/** A settings page with no options yet: says what applies today and links to the page that has related ones. */
export function SettingsPlaceholder({
  title,
  description,
  icon,
  state,
  detail,
  link,
}: {
  title: string
  description: string
  icon: IconSvgElement
  /** What is true today, e.g. "Agents are not installed". */
  state: string
  detail: string
  link: { to: LinkProps['to']; label: string }
}) {
  return (
    <Section title={title} description={description}>
      <Unavailable
        icon={icon}
        title={state}
        description={detail}
        action={
          <ButtonLink data-primary to={link.to} className="settings-link">
            {link.label}
          </ButtonLink>
        }
      />
    </Section>
  )
}
