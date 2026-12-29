import { ArrowLeft01Icon, MoreHorizontalIcon } from '@hugeicons/core-free-icons'
import { createLink } from '@tanstack/react-router'
import type { ComponentProps, ReactNode } from 'react'
import { NavigationButton } from '@/components/shell/navigation'
import { Button } from '@/components/ui/button/button'
import { Icon } from '@/components/ui/lib/icons'
import { usePageTitle } from '@/hooks/use-page-title'
import styles from './detail-page.module.css'

/** For the "not found" and error states that take the place of `DetailLayout`. */
export const detailState = styles.state
/** For the name of what the page is about, at the top of `head`. */
export const detailTitle = styles.title

/** The frame of a page about one thing: `DetailHeader`, then `DetailLayout`. */
export function DetailPage({
  title,
  isWide,
  children,
}: {
  /** Names the browser tab. */
  title: string
  /** As wide as the pages with lists, for one that holds a list itself. */
  isWide?: boolean
  children: ReactNode
}) {
  usePageTitle(title)
  return (
    <div className={styles.page} data-wide={isWide || undefined}>
      {children}
    </div>
  )
}

/** The way back and where this is, then the page's actions. */
export function DetailHeader({
  crumbs,
  isFull,
  children,
}: {
  crumbs: ReactNode
  /** For a page with a view that uses the whole panel. Its header does too, and has room for tabs. */
  isFull?: boolean
  children?: ReactNode
}) {
  return (
    <header className={styles.header} data-full={isFull || undefined}>
      <NavigationButton />
      <nav aria-label="Breadcrumb" className={styles.crumbs}>
        {crumbs}
      </nav>
      {children}
    </header>
  )
}

function BackAnchor({ children, ...props }: ComponentProps<'a'>) {
  return (
    <a {...props} className={styles.back}>
      <Icon icon={ArrowLeft01Icon} size={16} />
      <span>{children}</span>
    </a>
  )
}

export const BackLink = createLink(BackAnchor)

export function CrumbSeparator({ className }: { className?: string }) {
  return (
    <span className={[styles.separator, className].filter(Boolean).join(' ')} aria-hidden="true">
      /
    </span>
  )
}

export function CurrentCrumb({ canShrink, children }: { canShrink?: boolean; children: ReactNode }) {
  return (
    <span className={styles.current} data-shrinks={canShrink || undefined} aria-current="page">
      {children}
    </span>
  )
}

/** Opens the menu with the page's other actions. */
export function HeaderMenuButton({ label, ...props }: { label: string } & ComponentProps<typeof Button>) {
  return (
    <Button variant="ghost" size="sm" iconOnly {...props} aria-label={label} className={styles.menuButton}>
      <Icon icon={MoreHorizontalIcon} size={18} />
    </Button>
  )
}

/** The main actions. On phones they are in `BottomActions` instead, within reach of a thumb. */
export function HeaderActions({ children }: { children: ReactNode }) {
  return <div className={styles.headerActions}>{children}</div>
}

export function BottomActions({ children }: { children: ReactNode }) {
  return <div className={styles.bottomActions}>{children}</div>
}

/** The writing beside the properties. In a narrow panel the properties are a card between `head` and the rest. */
export function DetailLayout({
  label,
  head,
  side,
  children,
}: {
  /** What the page is about, e.g. "Issue". */
  label: string
  head: ReactNode
  side: ReactNode
  children: ReactNode
}) {
  return (
    <div className={styles.scroll} data-scroll="detail">
      <div className={styles.layout}>
        <section className={styles.head} aria-label={label}>
          {head}
        </section>
        <aside className={styles.side} aria-label={`${label} properties`}>
          <div className={styles.sideInner}>{side}</div>
        </aside>
        <div className={styles.main}>{children}</div>
      </div>
    </div>
  )
}

/** What matters most about it, in one line under its name. */
export function DetailFacts({ children }: { children: ReactNode }) {
  return <p className={styles.facts}>{children}</p>
}

/** A titled part under the head, such as the activity. */
export function DetailSection({ id, title, note, children }: { id: string; title: string; note?: ReactNode; children: ReactNode }) {
  return (
    <section aria-labelledby={id}>
      <div className={styles.sectionHead}>
        <h2 id={id} className={styles.sectionTitle}>
          {title}
        </h2>
        {note !== undefined && note !== false && (
          <span className={styles.sectionNote} aria-live="polite">
            {note}
          </span>
        )}
      </div>
      {children}
    </section>
  )
}

/** A line of text that is still loading. */
export function Placeholder({ width }: { width?: string }) {
  return <span className={styles.placeholder} style={{ width }} aria-hidden="true" />
}

const LINES = ['62%', '92%', '78%']
const ROWS = ['54%', '46%', '60%', '40%', '52%']

/** `head` is what is known already. */
export function DetailLoading({ label, head, children }: { label: string; head?: ReactNode; children?: ReactNode }) {
  return (
    <div className={styles.scroll} aria-busy="true" aria-label={label}>
      <div className={styles.layout}>
        <div className={styles.head}>{head || LINES.map((width) => <Placeholder key={width} width={width} />)}</div>
        <div className={styles.side} aria-hidden="true">
          <div className={styles.sideInner}>
            {ROWS.map((width) => (
              <span key={width} className={styles.placeholderRow}>
                <Placeholder />
                <Placeholder width={width} />
              </span>
            ))}
          </div>
        </div>
        {children && (
          <div className={styles.main} aria-hidden="true">
            {children}
          </div>
        )}
      </div>
    </div>
  )
}
