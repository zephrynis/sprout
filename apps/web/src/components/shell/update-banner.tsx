import { Cancel01Icon, PackageIcon } from '@hugeicons/core-free-icons'
import { useQuery } from '@tanstack/react-query'
import { useState } from 'react'
import { Icon } from '@/components/ui/lib/icons'
import { newReleaseQuery, sessionQuery } from '@/lib/api/queries'
import styles from './update-banner.module.css'

/** The version whose banner was dismissed in this browser. The next one shows again. */
const DISMISSED_KEY = 'sprout.update.dismissed'

/** Tells administrators, above every page, that this whole installation can be updated. */
export function UpdateBanner() {
  const isAdmin = useQuery(sessionQuery).data?.isAdmin === true
  const release = useQuery({ ...newReleaseQuery, enabled: isAdmin }).data
  const [dismissed, setDismissed] = useState(() => (typeof window === 'undefined' ? null : window.localStorage.getItem(DISMISSED_KEY)))
  if (!isAdmin || !release || release.version === dismissed) return null

  function dismiss(version: string) {
    window.localStorage.setItem(DISMISSED_KEY, version)
    setDismissed(version)
  }

  return (
    <section className={styles.banner} aria-label="Update available">
      <Icon icon={PackageIcon} size={16} className={styles.icon} />
      <p className={styles.text}>
        <strong>Sprout {release.version} is available.</strong> <span className={styles.detail}>This installation can be updated.</span>
      </p>
      <a href={release.url} target="_blank" rel="noreferrer" className={styles.link}>
        Release notes
      </a>
      <button type="button" className={styles.dismiss} aria-label="Dismiss" onClick={() => dismiss(release.version)}>
        <Icon icon={Cancel01Icon} size={16} />
      </button>
    </section>
  )
}
