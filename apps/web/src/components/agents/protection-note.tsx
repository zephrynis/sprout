import { Link } from '@tanstack/react-router'
import noteStyles from '@/components/connections/connections.module.css'
import type { PreviewRepository, Protection } from '@/lib/api/agents'
import { useSession } from '@/lib/session'
import styles from './runs.module.css'

const GITHUB_GUIDE =
  'https://docs.github.com/en/repositories/configuring-branches-and-merges-in-your-repository/managing-protected-branches/about-protected-branches'

/** Owners have Sprout's own list in the settings. Nobody else can open those. */
export function HowToProtect() {
  if (useSession()?.role === 'owner') {
    return (
      <Link className={noteStyles.link} to="/settings/agents">
        How to protect it
      </Link>
    )
  }
  return (
    <a className={noteStyles.link} href={GITHUB_GUIDE} target="_blank" rel="noreferrer">
      How to protect it
    </a>
  )
}

export const isWarned = (protection: Protection) => protection !== 'protected'

/** Says that nothing is known to keep an agent's code out of the main branch, once for all of them. */
export function ProtectionNote({ repositories }: { repositories: Pick<PreviewRepository, 'name' | 'branch' | 'protection'>[] }) {
  const warned = repositories.filter(({ protection }) => protection !== null && isWarned(protection))
  if (warned.length === 0) return null
  if (warned.length > 1) {
    return (
      <div className={noteStyles.note} data-tone="warning">
        <strong className={styles.noteTitle}>The main branch is not known to be protected in {warned.length} repositories</strong>
        <span className={styles.anywhere}>{warned.map(({ name }) => name).join(', ')}.</span> Each push starts a repository’s own checks before anyone has read
        the code. If those can write to the repository, they could merge it. <HowToProtect />
      </div>
    )
  }
  const [{ protection, name: repository, branch }] = warned
  return (
    <div className={noteStyles.note} data-tone="warning">
      <strong className={styles.noteTitle}>
        {protection === 'missing' ? `${branch} is not protected in ${repository}` : `Sprout can’t tell whether ${branch} is protected in ${repository}`}
      </strong>
      Each push starts the repository’s own checks before anyone has read the code. If those can write to the repository, they could merge it.{' '}
      <HowToProtect />
    </div>
  )
}
