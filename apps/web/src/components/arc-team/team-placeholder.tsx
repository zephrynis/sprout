import type { Icon } from '@tabler/icons-react'
import { IconHammer } from '@tabler/icons-react'
import styles from './arc-team.module.css'

/** Stand-in for a team page that is in the navigation but not built yet. */
export function TeamPlaceholder({ title, icon: IconComponent = IconHammer }: { title: string; icon?: Icon }) {
  return (
    <section className={styles.page} aria-labelledby="team-placeholder-title">
      <header className={styles.header}>
        <h1 id="team-placeholder-title" className={styles.title}>{title}</h1>
      </header>
      <div className={styles.state}>
        <span className={styles.stateIcon} aria-hidden="true">
          <IconComponent size={20} />
        </span>
        <p className={styles.stateTitle}>{`${title} is not built yet`}</p>
        <p className={styles.stateText}>This page has a place in the navigation, but nothing to show for now.</p>
      </div>
    </section>
  )
}
