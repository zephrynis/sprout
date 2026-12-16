import { IconFolderFilled, IconInboxFilled, IconStack2Filled } from '@tabler/icons-react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { Link, useNavigate } from '@tanstack/react-router'
import { NavTeams } from '@/components/nav-teams'
import { NavUser } from '@/components/nav-user'
import { NavWorkspace } from '@/components/nav-workspace'
import {
  Sidebar,
  SidebarContent,
  SidebarFooter,
  SidebarGroup,
  SidebarGroupContent,
  SidebarGroupLabel,
  SidebarHeader,
  SidebarMenu,
  SidebarMenuBadge,
  SidebarMenuButton,
  SidebarMenuItem,
  SidebarRail,
} from '@/components/ui/sidebar'
import { api } from '@/lib/api/client'
import {
  notificationsQuery,
  profileQuery,
  sessionQuery,
  teamsQuery,
  useJoinTeam,
} from '@/lib/api/queries'
import { useSession } from '@/lib/session'

const workspaceLinks = [
  { title: 'Inbox', to: '/inbox', icon: IconInboxFilled },
  { title: 'Issues', to: '/issues', icon: IconStack2Filled },
  { title: 'Projects', to: '/projects', icon: IconFolderFilled },
] as const

export function AppSidebar() {
  const session = useSession()
  const queryClient = useQueryClient()
  const navigate = useNavigate()
  const teams = useQuery(teamsQuery)
  const unread = (useQuery(notificationsQuery).data ?? []).filter((item) => !item.read).length
  const joinTeam = useJoinTeam()
  const avatarUrl = useQuery(profileQuery).data?.avatarUrl

  async function logOut() {
    // Even if the request fails, carry on: the visitor asked to leave this account.
    await api.signOut().catch(() => {})
    // Drop everything loaded for this account so the next one starts clean.
    queryClient.clear()
    queryClient.setQueryData(sessionQuery.queryKey, null)
    await navigate({ to: '/sign-in' })
  }

  return (
    <Sidebar collapsible="icon">
      <SidebarHeader>
        <NavWorkspace />
      </SidebarHeader>

      <SidebarContent>
        <SidebarGroup>
          <SidebarGroupLabel>Workspace</SidebarGroupLabel>
          <SidebarGroupContent>
            <SidebarMenu>
              {workspaceLinks.map((item) => (
                <SidebarMenuItem key={item.to}>
                  <SidebarMenuButton asChild tooltip={item.title}>
                    {/* Exact, so workspace Issues is not highlighted while a single issue is open. */}
                    <Link
                      to={item.to}
                      activeOptions={{ exact: true }}
                      activeProps={{ 'data-active': true }}
                    >
                      <item.icon />
                      <span>{item.title}</span>
                    </Link>
                  </SidebarMenuButton>
                  {item.to === '/inbox' && unread > 0 && (
                    <SidebarMenuBadge aria-label={`${unread} unread`}>{unread}</SidebarMenuBadge>
                  )}
                </SidebarMenuItem>
              ))}
            </SidebarMenu>
          </SidebarGroupContent>
        </SidebarGroup>
        <NavTeams
          teams={teams.data}
          isError={teams.isError}
          onRetry={() => teams.refetch()}
          onJoinTeam={(team) => joinTeam.mutate(team.id)}
        />
      </SidebarContent>

      <SidebarFooter>
        {session && (
          <NavUser
            user={{ ...session.user, avatar: avatarUrl ?? undefined }}
            isAdmin={session.isAdmin}
            onLogOut={logOut}
          />
        )}
      </SidebarFooter>

      <SidebarRail />
    </Sidebar>
  )
}
