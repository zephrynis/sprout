import type { IconSvgElement } from '@hugeicons/react'
import { Link, useParams } from '@tanstack/react-router'
import { Unavailable } from '@/components/arc-app/arc-unavailable'
import { Button } from '@/components/ui/button'
import styles from './arc-team.module.css'

/** A team page with no content yet: says where that work lives today and links there. */
export function TeamPlaceholder({
  title,
  icon,
  state,
  detail,
  link,
}: {
  title: string
  icon: IconSvgElement
  /** What is true today, e.g. "No triage queue yet". */
  state: string
  detail: string
  link: { to: '/teams/$teamKey/issues' | '/teams/$teamKey/projects'; label: string }
}) {
  const { teamKey } = useParams({ from: '/_app/teams/$teamKey' })
  return (
    <section className={styles.page} aria-labelledby="team-placeholder-title">
      <header className={styles.header}>
        <h1 id="team-placeholder-title" className={styles.title}>{title}</h1>
      </header>
      <div className={styles.state}>
        <Unavailable
          icon={icon}
          title={state}
          description={detail}
          action={
            <Button data-arc-primary asChild variant="outline" size="sm">
              <Link to={link.to} params={{ teamKey }}>{link.label}</Link>
            </Button>
          }
        />
      </div>
    </section>
  )
}
