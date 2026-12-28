import { UserAdd01Icon, UserMinus01Icon } from '@hugeicons/core-free-icons'
import { HeaderMenuButton } from '@/components/page/detail-page'
import { ActionItem, ActionMenu } from '@/components/ui/action-menu'
import { Icon } from '@/components/ui/lib/icons'
import type { Team } from '@/lib/api/client'
import { useJoinTeam, useLeaveTeam } from '@/lib/api/queries'

/** Leaves the team, or joins it. Leaving is not confirmed first, because joining again undoes it. */
export function TeamMenu({ team }: { team: Team }) {
  const join = useJoinTeam()
  const leave = useLeaveTeam()
  const isPending = join.isPending || leave.isPending
  return (
    <ActionMenu label="Team actions" align="start" trigger={<HeaderMenuButton label="Team actions" />}>
      {team.joined ? (
        <ActionItem icon={<Icon icon={UserMinus01Icon} size={16} />} onSelect={() => leave.mutate(team.id)} disabled={isPending}>
          Leave team
        </ActionItem>
      ) : (
        <ActionItem icon={<Icon icon={UserAdd01Icon} size={16} />} onSelect={() => join.mutate(team.id)} disabled={isPending}>
          Join team
        </ActionItem>
      )}
    </ActionMenu>
  )
}
