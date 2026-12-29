import { IconSeedlingFilled } from '@tabler/icons-react'
import type { CSSProperties, ReactNode, Ref } from 'react'
import styles from '@/components/auth/auth-layout.module.css'
import { usePageTitle } from '@/hooks/use-page-title'

/** The centred card that the sign-in, sign-up, invite and OAuth pages share. */
export function AuthLayout({
  title,
  description,
  children,
  footer,
  logoRef,
  logoTop,
}: {
  title: string
  description: string
  children: ReactNode
  /** Shown under the card, e.g. a link to the other auth page. */
  footer?: ReactNode
  logoRef?: Ref<HTMLDivElement>
  /**
   * Distance in px from the top of the page to the logo. Without it the card is centred, so a step of a different
   * height would move the logo and heading; pass the previous step's distance to keep them where they were.
   */
  logoTop?: number
}) {
  usePageTitle(title)
  return (
    <main
      className={styles.page}
      data-anchored={logoTop === undefined ? undefined : ''}
      style={logoTop === undefined ? undefined : ({ '--logo-top': `${logoTop}px` } as CSSProperties)}
    >
      <div className={styles.card}>
        <div className={styles.header}>
          <div ref={logoRef} className={styles.mark}>
            <IconSeedlingFilled aria-hidden="true" className="size-5" />
          </div>
          <div>
            <h1 className={styles.title}>{title}</h1>
            <p className={styles.description}>{description}</p>
          </div>
        </div>
        <div className={styles.body}>{children}</div>
        {footer && <p className={styles.footer}>{footer}</p>}
      </div>
    </main>
  )
}
