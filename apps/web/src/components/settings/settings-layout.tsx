import { IconArrowLeft, type Icon } from '@tabler/icons-react'
import { Link, Outlet, type LinkProps } from '@tanstack/react-router'
import type { ReactNode } from 'react'
import {
  Sidebar,
  SidebarContent,
  SidebarGroup,
  SidebarGroupContent,
  SidebarGroupLabel,
  SidebarHeader,
  SidebarInset,
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
  SidebarProvider,
  SidebarRail,
  SidebarTrigger,
} from '@/components/ui/sidebar'

export interface SettingsNavItem {
  title: string
  to: LinkProps['to']
  icon: Icon
}

/**
 * The frame for a group of settings pages: its own sidebar listing the pages, in place of
 * the app's, with a way back. The current page renders beside it.
 */
export function SettingsLayout({
  title,
  subtitle,
  items,
}: {
  /** Heads the list of pages, e.g. "Workspace settings". */
  title: string
  /** What the settings apply to, e.g. the workspace's name. */
  subtitle?: string
  items: SettingsNavItem[]
}) {
  return (
    <SidebarProvider>
      <Sidebar collapsible="icon">
        <SidebarHeader>
          <SidebarMenu>
            <SidebarMenuItem>
              <SidebarMenuButton asChild tooltip="Back to Sprout">
                <Link to="/">
                  <IconArrowLeft />
                  <span>Back to Sprout</span>
                </Link>
              </SidebarMenuButton>
            </SidebarMenuItem>
          </SidebarMenu>
        </SidebarHeader>
        <SidebarContent>
          <SidebarGroup>
            <SidebarGroupLabel>{title}</SidebarGroupLabel>
            <SidebarGroupContent>
              <SidebarMenu>
                {items.map((item) => (
                  <SidebarMenuItem key={item.title}>
                    <SidebarMenuButton asChild tooltip={item.title}>
                      <Link to={item.to} activeProps={{ 'data-active': true }}>
                        <item.icon />
                        <span>{item.title}</span>
                      </Link>
                    </SidebarMenuButton>
                  </SidebarMenuItem>
                ))}
              </SidebarMenu>
            </SidebarGroupContent>
          </SidebarGroup>
        </SidebarContent>
        <SidebarRail />
      </Sidebar>
      <SidebarInset className="h-svh min-w-0 overflow-hidden">
        <header className="flex h-12 shrink-0 items-center gap-2 border-b px-4 text-sm">
          <SidebarTrigger className="-ml-1" />
          <h1 className="font-medium">{title}</h1>
          {subtitle && <span className="truncate text-muted-foreground">{subtitle}</span>}
        </header>
        <div className="flex-1 overflow-y-auto">
          <div className="mx-auto flex w-full max-w-2xl flex-col gap-10 p-6">
            <Outlet />
          </div>
        </div>
      </SidebarInset>
    </SidebarProvider>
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
      <div className="flex items-start gap-4">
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
export const row = 'flex min-h-12 items-center gap-3 border-b px-3 py-2 text-sm last:border-b-0'
