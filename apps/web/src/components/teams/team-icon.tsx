import {
  IconCoinFilled,
  IconFlagFilled,
  IconFlameFilled,
  IconLifebuoyFilled,
  IconPaletteFilled,
  IconSettingsFilled,
  IconTerminal2Filled,
  type Icon,
} from '@tabler/icons-react'
import type { Team } from '@/lib/api/client'

const SYMBOLS: Record<string, Icon> = {
  terminal: IconTerminal2Filled,
  palette: IconPaletteFilled,
  flame: IconFlameFilled,
  lifebuoy: IconLifebuoyFilled,
  coin: IconCoinFilled,
  settings: IconSettingsFilled,
  flag: IconFlagFilled,
}

export const TEAM_SYMBOLS = Object.keys(SYMBOLS)

export function teamIconKind(icon: string) {
  if (icon.startsWith('data:')) return 'image'
  return /^[a-z]/.test(icon) ? 'symbol' : 'emoji'
}

/** A team's icon, wherever the team is named: a symbol in the team's colour, an emoji or an image. */
export function TeamIcon({ team }: { team: Pick<Team, 'icon' | 'color'> }) {
  const kind = teamIconKind(team.icon)
  if (kind === 'image') return <img src={team.icon} alt="" className="size-4 shrink-0 rounded-sm" />
  if (kind === 'emoji') {
    return (
      <span aria-hidden="true" className="grid size-4 shrink-0 place-items-center font-emoji text-sm/none">
        {team.icon}
      </span>
    )
  }
  // Fall back to the flag for an icon name this version of the app does not know.
  const Symbol = SYMBOLS[team.icon] ?? IconFlagFilled
  return <Symbol aria-hidden="true" style={{ color: `color-mix(in oklab, ${team.color} var(--team-color), var(--foreground))` }} className="size-4 shrink-0" />
}
