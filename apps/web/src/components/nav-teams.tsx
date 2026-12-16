import {
  IconChevronRight,
  IconCircleDotFilled,
  IconFileTextFilled,
  IconFolderFilled,
  IconHomeFilled,
  IconInboxFilled,
  IconPlus,
} from '@tabler/icons-react'
import { Link, useNavigate, useParams } from '@tanstack/react-router'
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
import { ApiError, type Team } from '@/lib/api/client'
import { useCreateTeam } from '@/lib/api/queries'

// Every team has the same sections, each at its own address under the team.
const teamSections = [
  { title: 'Home', to: '/teams/$teamKey', icon: IconHomeFilled, exact: true },
  { title: 'Triage', to: '/teams/$teamKey/triage', icon: IconInboxFilled, exact: false },
  { title: 'Issues', to: '/teams/$teamKey/issues', icon: IconCircleDotFilled, exact: false },
  { title: 'Projects', to: '/teams/$teamKey/projects', icon: IconFolderFilled, exact: false },
  { title: 'Docs', to: '/teams/$teamKey/docs', icon: IconFileTextFilled, exact: false },
] as const

export interface NavTeamsProps {
  /** Every team in the workspace; `undefined` while they are loading. */
  teams: Team[] | undefined
  isError: boolean
  onRetry: () => void
  onJoinTeam: (team: Team) => void
}

export function NavTeams({ teams, isError, onRetry, onJoinTeam }: NavTeamsProps) {
  const [createOpen, setCreateOpen] = useState(false)
  // The team whose page is open starts expanded; with none open, the first team does.
  const activeTeamKey = useParams({ strict: false, select: (params) => params.teamKey })?.toUpperCase()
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
      <CreateTeamDialog open={createOpen} onOpenChange={setCreateOpen} />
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
              defaultOpen={activeTeamKey ? team.key === activeTeamKey : index === 0}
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
                            params={{ teamKey: team.key }}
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

/** What the ID field suggests for a name: its first three letters or digits, upper-cased. */
const suggestKey = (name: string) => name.replace(/[^a-z0-9]/gi, '').slice(0, 3).toUpperCase()

const KEY_PATTERN = /^[A-Z0-9]{2,10}$/

function CreateTeamDialog({
  open,
  onOpenChange,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
}) {
  const createTeam = useCreateTeam()
  const navigate = useNavigate()
  const [name, setName] = useState('')
  /** `null` until the ID field is edited; until then it follows the name. */
  const [editedKey, setEditedKey] = useState<string | null>(null)
  const key = editedKey ?? suggestKey(name)
  const trimmedName = name.trim()
  const keyValid = KEY_PATTERN.test(key)

  function handleOpenChange(next: boolean) {
    if (!next) {
      setName('')
      setEditedKey(null)
      createTeam.reset()
    }
    onOpenChange(next)
  }

  function handleSubmit(event: FormEvent) {
    event.preventDefault()
    if (!trimmedName || !keyValid || createTeam.isPending) return
    createTeam.mutate(
      { name: trimmedName, key },
      {
        onSuccess: (team) => {
          handleOpenChange(false)
          void navigate({ to: '/teams/$teamKey/issues', params: { teamKey: team.key } })
        },
      },
    )
  }

  // Only complain about the ID once something has been typed into it or the name.
  const keyError =
    key !== '' && !keyValid
      ? 'Use 2 to 10 letters and digits.'
      : createTeam.error instanceof ApiError && createTeam.error.code === 'key_taken'
        ? createTeam.error.message
        : undefined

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
          <div className="grid gap-2">
            <label htmlFor="team-key" className="text-sm font-medium">
              Team ID
            </label>
            <Input
              id="team-key"
              value={key}
              // Upper-case as you type, and drop anything that is not a letter or digit.
              onChange={(event) => {
                setEditedKey(event.target.value.replace(/[^a-z0-9]/gi, '').toUpperCase())
                // A "that ID is taken" message no longer applies once the ID changes.
                createTeam.reset()
              }}
              placeholder="e.g. PLT"
              autoComplete="off"
              maxLength={10}
              aria-invalid={keyError ? true : undefined}
              aria-describedby="team-key-help"
              className="font-mono"
            />
            <p
              id="team-key-help"
              className={keyError ? 'text-sm text-destructive' : 'text-sm text-muted-foreground'}
            >
              {keyError ??
                `Used in issue numbers, such as ${keyValid ? key : 'PLT'}-12, and in the team's address. It cannot be changed later.`}
            </p>
          </div>
          {createTeam.isError && !keyError && (
            <p role="alert" className="text-sm text-destructive">
              The team could not be created. Try again.
            </p>
          )}
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => handleOpenChange(false)}>
              Cancel
            </Button>
            <Button type="submit" disabled={!trimmedName || !keyValid || createTeam.isPending}>
              {createTeam.isPending ? 'Creating…' : 'Create team'}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}
