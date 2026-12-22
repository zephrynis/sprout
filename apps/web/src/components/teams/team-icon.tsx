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
import type { Team, TeamIconName } from '@/lib/api/client'

const ICONS: Record<TeamIconName, Icon> = {
  terminal: IconTerminal2Filled,
  palette: IconPaletteFilled,
  flame: IconFlameFilled,
  lifebuoy: IconLifebuoyFilled,
  coin: IconCoinFilled,
  settings: IconSettingsFilled,
  flag: IconFlagFilled,
}

/** A team's icon, drawn in the team's colour. */
export function TeamIcon({ team }: { team: Pick<Team, 'icon' | 'color'> }) {
  // Fall back to the flag for an icon name this version of the app does not know.
  const IconComponent = ICONS[team.icon] ?? IconFlagFilled
  return (
    <IconComponent aria-hidden="true" style={{ color: team.color }} className="size-4 shrink-0" />
  )
}
