import type { IconSvgElement } from '@hugeicons/react'
import { useParams } from '@tanstack/react-router'
import { ButtonLink } from '@/components/ui/button-link'
import { Unavailable } from '@/components/ui/unavailable'
import { usePageTitle } from '@/hooks/use-page-title'
import { useTeam } from '@/lib/sync'
import styles from './team-pages.module.css'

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
  const team = useTeam(teamKey)
  usePageTitle(team ? `${title} · ${team.name}` : undefined)
  return (
    <section className={styles.state} aria-labelledby="team-placeholder-title">
      <h1 id="team-placeholder-title" className="sr-only">{title}</h1>
      <Unavailable
        icon={icon}
        title={state}
        description={detail}
        action={
          <ButtonLink data-primary to={link.to} params={{ teamKey }}>
            {link.label}
          </ButtonLink>
        }
      />
    </section>
  )
}
