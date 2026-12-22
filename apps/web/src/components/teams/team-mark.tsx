import type { Team } from '@/lib/api/client'
import styles from './team-mark.module.css'

/** A team's initial on its colour, wherever the team is named. */
export function TeamMark({ team, className }: { team: Pick<Team, 'name' | 'color'>; className?: string }) {
  return (
    <span
      className={[styles.mark, className].filter(Boolean).join(' ')}
      style={{ ['--team' as string]: team.color }}
      aria-hidden="true"
    >
      {team.name.slice(0, 1).toUpperCase()}
    </span>
  )
}
