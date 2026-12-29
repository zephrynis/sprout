import type { ComponentProps, ReactNode } from 'react'
import { NavigationButton } from '@/components/shell/navigation'
import { usePageTitle } from '@/hooks/use-page-title'
import type { Team } from '@/lib/api/client'
import styles from './list-page.module.css'

/** For the empty and error states that fill `ListContent`. */
export const listState = styles.state

/** For the element that holds what a page passes as `toolbar`. */
export const listToolbar = styles.toolbar

/** The frame of a page that lists things: one row to search, filter and act from, then what the page puts under it. */
export function ListPage({
  title,
  toolbar,
  actions,
  team,
  className,
  children,
  ...props
}: {
  title: string
  toolbar: ReactNode
  actions?: ReactNode
  /** The team this is a page of. Its own header already has the navigation button. */
  team?: Team
} & Omit<ComponentProps<'div'>, 'title'>) {
  usePageTitle(team ? `${title} · ${team.name}` : title)
  return (
    <div {...props} className={[styles.page, className].filter(Boolean).join(' ')}>
      <header className={styles.header}>
        {!team && <NavigationButton />}
        <h1 className="sr-only">{title}</h1>
        {toolbar}
        {actions && <div className={styles.actions}>{actions}</div>}
      </header>
      {children}
    </div>
  )
}

/** The part that scrolls. */
export function ListContent({ className, ...props }: ComponentProps<'div'>) {
  return <div {...props} className={[styles.content, className].filter(Boolean).join(' ')} />
}
