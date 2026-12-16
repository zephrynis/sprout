import { IconCheck, IconSeedlingFilled, IconSelector, IconSettingsFilled, IconUserPlus } from '@tabler/icons-react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Link, useNavigate } from '@tanstack/react-router'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import {
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
  useSidebar,
} from '@/components/ui/sidebar'
import { api } from '@/lib/api/client'
import { sessionQuery, workspacesQuery } from '@/lib/api/queries'
import { useSession } from '@/lib/session'

/** The sidebar header: shows the current workspace and opens a menu to switch or manage it. */
export function NavWorkspace() {
  const { isMobile } = useSidebar()
  const session = useSession()
  const workspaces = useQuery(workspacesQuery).data ?? []
  const queryClient = useQueryClient()
  const navigate = useNavigate()

  const switchWorkspace = useMutation({
    mutationFn: api.switchWorkspace,
    onSuccess: async (next) => {
      // Everything cached belongs to the previous workspace.
      queryClient.clear()
      queryClient.setQueryData(sessionQuery.queryKey, next)
      await navigate({ to: '/inbox' })
    },
  })

  const name = session?.workspace.name ?? 'Workspace'

  return (
    <SidebarMenu>
      <SidebarMenuItem>
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <SidebarMenuButton
              size="lg"
              className="data-[state=open]:bg-sidebar-accent data-[state=open]:text-sidebar-accent-foreground"
            >
              <div className="flex aspect-square size-8 items-center justify-center rounded-lg bg-sidebar-primary text-sidebar-primary-foreground">
                <IconSeedlingFilled className="size-4" />
              </div>
              <span className="truncate font-semibold">{name}</span>
              <IconSelector className="ml-auto size-4" />
            </SidebarMenuButton>
          </DropdownMenuTrigger>
          <DropdownMenuContent
            className="w-(--radix-dropdown-menu-trigger-width) min-w-56 rounded-lg"
            side={isMobile ? 'bottom' : 'right'}
            align="start"
            sideOffset={4}
          >
            <DropdownMenuLabel>Workspaces</DropdownMenuLabel>
            <DropdownMenuGroup>
              {workspaces.map((workspace) => {
                const current = workspace.id === session?.workspace.id
                return (
                  <DropdownMenuItem
                    key={workspace.id}
                    disabled={switchWorkspace.isPending}
                    onSelect={() => !current && switchWorkspace.mutate(workspace.id)}
                  >
                    <span className="truncate">{workspace.name}</span>
                    {current && <IconCheck role="img" aria-label="Current workspace" className="ml-auto" />}
                  </DropdownMenuItem>
                )
              })}
            </DropdownMenuGroup>
            <DropdownMenuSeparator />
            <DropdownMenuItem asChild>
              <Link to="/settings">
                <IconSettingsFilled />
                Workspace settings
              </Link>
            </DropdownMenuItem>
            <DropdownMenuItem asChild>
              <Link to="/settings">
                <IconUserPlus />
                Invite people
              </Link>
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </SidebarMenuItem>
    </SidebarMenu>
  )
}
