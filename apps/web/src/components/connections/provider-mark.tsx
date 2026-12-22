import { IconBrandGithubFilled, IconBrandGitlab, IconGitFork, IconPlug, type Icon } from '@tabler/icons-react'
import styles from './connections.module.css'

/** Logos by provider id. Forgejo's is not in the icon set, so it gets the fork it is named after. */
const MARKS: Record<string, Icon> = {
  github: IconBrandGithubFilled,
  gitlab: IconBrandGitlab,
  forgejo: IconGitFork,
}

export function ProviderMark({ provider }: { provider: string }) {
  const Mark = MARKS[provider] ?? IconPlug
  return (
    <span className={styles.mark} aria-hidden="true">
      <Mark />
    </span>
  )
}
