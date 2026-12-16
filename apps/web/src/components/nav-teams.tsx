import {
  IconChevronRight,
  IconCircleDotFilled,
  IconFileTextFilled,
  IconFolderFilled,
  IconHomeFilled,
  IconInboxFilled,
  IconPlus,
} from '@tabler/icons-react'
import { Link, useParams } from '@tanstack/react-router'
import { useState, type FormEvent } from 'react'
import { TeamIcon } from '@/components/team-icon'
import { Button } from '@/components/ui/button'
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from '@/components/ui/collapsible'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import { Input } from '@/components/ui/input'
import {
  SidebarGroup,
  SidebarGroupAction,
  SidebarGroupContent,
  SidebarGroupLabel,
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
  SidebarMenuSkeleton,
  SidebarMenuSub,
  SidebarMenuSubButton,
  SidebarMenuSubItem,
} from '@/components/ui/sidebar'
import type { Team } from '@/lib/api/client'

// Every team has the same sections, each at its own address under the team.
const teamSections = [
  { title: 'Home', to: '/teams/$teamId', icon: IconHomeFilled, exact: true },
  { title: 'Triage', to: '/teams/$teamId/triage', icon: IconInboxFilled, exact: false },
  { title: 'Issues', to: '/teams/$teamId/issues', icon: IconCircleDotFilled, exact: false },
  { title: 'Projects', to: '/teams/$teamId/projects', icon: IconFolderFilled, exact: false },
  { title: 'Docs', to: '/teams/$teamId/docs', icon: IconFileTextFilled, exact: false },
] as const

export interface NavTeamsProps {
  /** Every team in the workspace; `undefined` while they are loading. */
  teams: Team[] | undefined
  isError: boolean
  onRetry: () => void
  onJoinTeam: (team: Team) => void
  onCreateTeam: (name: string) => void
}

export function NavTeams({ teams, isError, onRetry, onJoinTeam, onCreateTeam }: NavTeamsProps) {
  const [createOpen, setCreateOpen] = useState(false)
  // The team whose page is open starts expanded; with none open, the first team does.
  const activeTeamId = useParams({ strict: false, select: (params) => params.teamId })
  const joined = teams?.filter((team) => team.joined) ?? []
  const joinableTeams = teams?.filter((team) => !team.joined) ?? []

  return (
    <SidebarGroup>
      <SidebarGroupLabel>Your teams</SidebarGroupLabel>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <SidebarGroupAction title="Join or create a team">
            <IconPlus />
            <span className="sr-only">Join or create a team</span>
          </SidebarGroupAction>
        </DropdownMenuTrigger>
        <DropdownMenuContent side="right" align="start" className="min-w-56">
          <DropdownMenuLabel>Join a team</DropdownMenuLabel>
          <DropdownMenuGroup>
            {joinableTeams.length === 0 && (
              <DropdownMenuItem disabled>No other teams to join</DropdownMenuItem>
            )}
            {joinableTeams.map((team) => (
              <DropdownMenuItem key={team.id} onSelect={() => onJoinTeam(team)}>
                <TeamIcon team={team} />
                {team.name}
              </DropdownMenuItem>
            ))}
          </DropdownMenuGroup>
          <DropdownMenuSeparator />
          <DropdownMenuItem onSelect={() => setCreateOpen(true)}>
            <IconPlus />
            Create new team
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
      <CreateTeamDialog open={createOpen} onOpenChange={setCreateOpen} onCreate={onCreateTeam} />
      <SidebarGroupContent>
        <SidebarMenu>
          {teams === undefined && !isError && (
            <div aria-busy="true" aria-label="Loading teams">
              <SidebarMenuSkeleton showIcon />
              <SidebarMenuSkeleton showIcon />
              <SidebarMenuSkeleton showIcon />
            </div>
          )}
          {isError && (
            <li className="flex flex-col items-start gap-1.5 px-2 py-1 text-xs text-muted-foreground group-data-[collapsible=icon]:hidden">
              <span role="alert">Teams could not be loaded.</span>
              <Button variant="outline" size="xs" onClick={onRetry}>
                Try again
              </Button>
            </li>
          )}
          {teams !== undefined && joined.length === 0 && (
            <li className="px-2 py-1 text-xs text-muted-foreground group-data-[collapsible=icon]:hidden">
              You are not in any teams yet. Use the plus button to join or create one.
            </li>
          )}
          {joined.map((team, index) => (
            <Collapsible
              key={team.id}
              asChild
              defaultOpen={activeTeamId ? team.id === activeTeamId : index === 0}
              className="group/team"
            >
              <SidebarMenuItem>
                <CollapsibleTrigger asChild>
                  <SidebarMenuButton tooltip={team.name}>
                    <TeamIcon team={team} />
                    <span>{team.name}</span>
                    <IconChevronRight className="ml-auto transition-transform group-data-[state=open]/team:rotate-90" />
                  </SidebarMenuButton>
                </CollapsibleTrigger>
                <CollapsibleContent>
                  <SidebarMenuSub>
                    {teamSections.map((section) => (
                      <SidebarMenuSubItem key={section.title}>
                        <SidebarMenuSubButton asChild>
                          <Link
                            to={section.to}
                            params={{ teamId: team.id }}
                            activeOptions={{ exact: section.exact }}
                            activeProps={{ 'data-active': true }}
                          >
                            <section.icon />
                            <span>{section.title}</span>
                          </Link>
                        </SidebarMenuSubButton>
                      </SidebarMenuSubItem>
                    ))}
                  </SidebarMenuSub>
                </CollapsibleContent>
              </SidebarMenuItem>
            </Collapsible>
          ))}
        </SidebarMenu>
      </SidebarGroupContent>
    </SidebarGroup>
  )
}

function CreateTeamDialog({
  open,
  onOpenChange,
  onCreate,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  onCreate: (name: string) => void
}) {
  const [name, setName] = useState('')
  const trimmed = name.trim()

  function handleOpenChange(next: boolean) {
    if (!next) setName('')
    onOpenChange(next)
  }

  function handleSubmit(event: FormEvent) {
    event.preventDefault()
    if (!trimmed) return
    onCreate(trimmed)
    handleOpenChange(false)
  }

  return (
    <Dialog open={open} onOpenChange={handleOpenChange}>
      <DialogContent className="sm:max-w-sm">
        <form onSubmit={handleSubmit} className="grid gap-4">
          <DialogHeader>
            <DialogTitle>Create a team</DialogTitle>
            <DialogDescription>
              Each team gets its own home, triage, issues, projects and docs.
            </DialogDescription>
          </DialogHeader>
          <div className="grid gap-2">
            <label htmlFor="team-name" className="text-sm font-medium">
              Team name
            </label>
            <Input
              id="team-name"
              value={name}
              onChange={(event) => setName(event.target.value)}
              placeholder="e.g. Platform"
              autoComplete="off"
              autoFocus
            />
          </div>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => handleOpenChange(false)}>
              Cancel
            </Button>
            <Button type="submit" disabled={!trimmed}>
              Create team
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}
