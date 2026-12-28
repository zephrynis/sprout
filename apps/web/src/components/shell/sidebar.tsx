import {
  ArrowDown01Icon,
  Folder01Icon,
  GitPullRequestIcon,
  InboxIcon,
  Logout03Icon,
  PanelLeftCloseIcon,
  PanelLeftOpenIcon,
  Plant01Icon,
  Settings02Icon,
  Task01Icon,
  Tick02Icon,
  UnfoldMoreIcon,
  UserAdd01Icon,
  UserCircleIcon,
} from '@hugeicons/core-free-icons'
import * as Menu from '@radix-ui/react-dropdown-menu'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Link, useNavigate } from '@tanstack/react-router'
import { useRef, useState, type ReactElement, type ReactNode } from 'react'
import { TeamIcon } from '@/components/teams/team-icon'
import { Avatar } from '@/components/ui/avatar/avatar'
import menuStyles from '@/components/ui/dropdown-menu/dropdown-menu.module.css'
import { Icon } from '@/components/ui/lib/icons'
import { Tooltip } from '@/components/ui/tooltip/tooltip'
import { api } from '@/lib/api/client'
import {
  useJoinTeam,
  notificationsQuery,
  profileQuery,
  projectsQuery,
  sessionQuery,
  teamsQuery,
  workspacesQuery,
} from '@/lib/api/queries'
import { shownRepositoriesQuery } from '@/lib/api/pull-requests'
import { useSession } from '@/lib/session'
import styles from './sidebar.module.css'

export type NavKey = 'inbox' | 'issues' | 'projects' | 'pull-requests'

const NAV = [
  { key: 'inbox', label: 'Inbox', to: '/inbox', icon: InboxIcon },
  { key: 'issues', label: 'Issues', to: '/issues', icon: Task01Icon },
  { key: 'projects', label: 'Projects', to: '/projects', icon: Folder01Icon },
  // Only once a repository is shown.
  { key: 'pull-requests', label: 'Pull requests', to: '/pull-requests', icon: GitPullRequestIcon },
] as const

/** In the icon-only rail every row names itself in a tooltip; at full width the label is already visible. */
function RailTip({ show, label, children }: { show: boolean; label: string; children: ReactElement }) {
  if (!show) return children
  return (
    <Tooltip content={label} side="right">
      {children}
    </Tooltip>
  )
}

/** A dropdown menu with its own trigger (workspace, account, teams), styled like every other menu. */
function SidebarMenu({
  trigger,
  children,
  onCloseAutoFocus,
  align = 'start',
  side = 'bottom',
}: {
  trigger: ReactNode
  children: ReactNode
  onCloseAutoFocus?: (event: Event) => void
  align?: 'start' | 'end'
  side?: 'top' | 'bottom'
}) {
  return (
    <Menu.Root>
      <Menu.Trigger asChild>{trigger}</Menu.Trigger>
      <Menu.Portal>
        <Menu.Content
          onCloseAutoFocus={onCloseAutoFocus}
          className={`${menuStyles.menu} ${styles.menu}`}
          side={side}
          align={align}
          sideOffset={6}
          collisionPadding={12}
          loop
        >
          {children}
        </Menu.Content>
      </Menu.Portal>
    </Menu.Root>
  )
}

function MenuItem({
  icon,
  children,
  onSelect,
  disabled,
  trailing,
}: {
  icon?: ReactNode
  children: ReactNode
  onSelect?: () => void
  disabled?: boolean
  trailing?: ReactNode
}) {
  return (
    <Menu.Item className={`${menuStyles.item} ${styles.menuItem}`} onSelect={onSelect} disabled={disabled}>
      {icon && (
        <span className={menuStyles.icon} aria-hidden="true">
          {icon}
        </span>
      )}
      <span className={styles.menuLabel}>{children}</span>
      {trailing}
    </Menu.Item>
  )
}

function WorkspaceSwitcher() {
  const session = useSession()
  const workspaces = useQuery(workspacesQuery).data ?? []
  const queryClient = useQueryClient()
  const navigate = useNavigate()
  const name = session?.workspace.name ?? 'Workspace'

  const switchWorkspace = useMutation({
    meta: { failure: 'That workspace could not be opened. Try again.' },
    mutationFn: api.switchWorkspace,
    onSuccess: (next) => {
      // The session first, so that whatever is on the screen moves to the new workspace. That also deletes
      // what was read about agents: see `viewer-change.ts`.
      queryClient.setQueryData(sessionQuery.queryKey, next)
      // Everything else cached belongs to the previous workspace, too, and is read anew.
      const isKept = [sessionQuery.queryKey[0], 'agents']
      void queryClient.resetQueries({ predicate: ({ queryKey }) => !isKept.includes(String(queryKey[0])) })
    },
  })

  return (
    <SidebarMenu
      trigger={
        <button type="button" className={styles.workspace} aria-label={`Workspace: ${name}. Switch workspace`}>
          <span className={styles.logo} aria-hidden="true">
            <Icon icon={Plant01Icon} size={14} />
          </span>
          <span className={styles.workspaceName}>{name}</span>
          <Icon icon={ArrowDown01Icon} size={14} className={styles.workspaceChevron} />
        </button>
      }
    >
      <Menu.Label className={styles.menuHeading}>Workspaces</Menu.Label>
      {workspaces.map((workspace) => {
        const current = workspace.id === session?.workspace.id
        return (
          <MenuItem
            key={workspace.id}
            disabled={switchWorkspace.isPending}
            onSelect={() => !current && switchWorkspace.mutate(workspace.id)}
            trailing={current ? <Icon icon={Tick02Icon} size={16} className={styles.menuCheck} /> : null}
          >
            {workspace.name}
          </MenuItem>
        )
      })}
      <Menu.Separator className={menuStyles.separator} />
      <MenuItem icon={<Icon icon={Settings02Icon} />} onSelect={() => void navigate({ to: '/settings' })}>
        Workspace settings
      </MenuItem>
      <MenuItem icon={<Icon icon={UserAdd01Icon} />} onSelect={() => void navigate({ to: '/settings/invites' })}>
        Invite people
      </MenuItem>
    </SidebarMenu>
  )
}

function AccountMenu() {
  const session = useSession()
  const avatarUrl = useQuery(profileQuery).data?.avatarUrl ?? undefined
  const queryClient = useQueryClient()
  const navigate = useNavigate()
  if (!session) return null

  async function logOut() {
    // Even if the request fails, carry on: the visitor asked to leave this account.
    await api.signOut().catch(() => {})
    queryClient.clear()
    queryClient.setQueryData(sessionQuery.queryKey, null)
    await navigate({ to: '/sign-in' })
  }

  return (
    <SidebarMenu
      side="top"
      trigger={
        <button type="button" className={styles.account} aria-label={`Account: ${session.user.name}`}>
          <Avatar name={session.user.name} src={avatarUrl} size="sm" className={styles.accountAvatar} />
          <span className={styles.accountText}>
            <span className={styles.accountName}>{session.user.name}</span>
            <span className={styles.accountEmail}>{session.user.email}</span>
          </span>
          <Icon icon={UnfoldMoreIcon} size={14} className={styles.accountChevron} />
        </button>
      }
    >
      <MenuItem icon={<Icon icon={UserCircleIcon} />} onSelect={() => void navigate({ to: '/account' })}>
        Account
      </MenuItem>
      {session.isAdmin && (
        <MenuItem icon={<Icon icon={Settings02Icon} />} onSelect={() => void navigate({ to: '/admin' })}>
          Admin settings
        </MenuItem>
      )}
      <MenuItem icon={<Icon icon={Settings02Icon} />} onSelect={() => void navigate({ to: '/settings' })}>
        Workspace settings
      </MenuItem>
      <Menu.Separator className={menuStyles.separator} />
      <MenuItem icon={<Icon icon={Logout03Icon} />} onSelect={() => void logOut()}>
        Log out
      </MenuItem>
    </SidebarMenu>
  )
}

function Teams({ onCreateTeam, onNavigate, collapsed }: { onCreateTeam: () => void; onNavigate?: () => void; collapsed: boolean }) {
  const teams = useQuery(teamsQuery)
  const projects = useQuery(projectsQuery).data ?? []
  const [open, setOpen] = useState(true)
  const joined = (teams.data ?? []).filter((team) => team.joined)
  const openingDialog = useRef(false)
  const join = useJoinTeam()

  return (
    <section className={styles.section}>
      <button
        type="button"
        className={styles.sectionHead}
        aria-expanded={open}
        onClick={() => setOpen((value) => !value)}
      >
        Teams
        <Icon icon={ArrowDown01Icon} size={14} className={styles.sectionChevron} />
      </button>
      <div className={styles.teamList} inert={!open && !collapsed}>
        <ul className={styles.list} aria-label={collapsed ? 'Teams' : undefined}>
          {teams.isPending
            ? Array.from({ length: 2 }, (_, index) => (
                <li key={index} className={styles.itemPlaceholder} aria-hidden="true">
                  <span />
                  <span style={{ width: `${48 + index * 18}%` }} />
                </li>
              ))
            : joined.map((team) => {
                const count = projects.filter((project) => project.teams.some((t) => t.id === team.id)).length
                return (
                  <li key={team.id}>
                    <RailTip show={collapsed} label={team.name}>
                    <Link
                      to="/teams/$teamKey"
                      params={{ teamKey: team.key }}
                      className={styles.item}
                      activeProps={{ 'data-active': true }}
                      aria-label={collapsed ? team.name : undefined}
                      onClick={onNavigate}
                    >
                      <TeamIcon team={team} />
                      <span className={styles.itemLabel}>{team.name}</span>
                      {count > 0 && (
                        <span className={styles.count} aria-label={`${count} projects`}>
                          {count}
                        </span>
                      )}
                    </Link>
                    </RailTip>
                  </li>
                )
              })}
          <li>
            <SidebarMenu onCloseAutoFocus={(event) => {
              if (openingDialog.current) event.preventDefault()
              openingDialog.current = false
            }} trigger={<button className={styles.item} aria-label="Join or create a team">
              <span aria-hidden="true">＋</span><span className={styles.itemLabel}>Join or create a team</span>
            </button>}>
              {teams.isError && <MenuItem onSelect={() => void teams.refetch()}>Retry loading teams</MenuItem>}
              {teams.data?.filter(team => !team.joined).map(team => (
                <MenuItem key={team.id} disabled={join.isPending} onSelect={() => join.mutate(team.id)}>
                  Join {team.name}
                </MenuItem>
              ))}
              <MenuItem onSelect={() => {
                openingDialog.current = true
                onCreateTeam()
              }}>Create new team</MenuItem>
            </SidebarMenu>
          </li>
        </ul>
      </div>
    </section>
  )
}

/**
 * Workspace switcher, the workspace's pages, the teams you are in, and your account.
 * With `onToggleCollapsed` it can fold to an icon-only rail (`collapsed`).
 */
export function Sidebar({
  onCreateTeam,
  active,
  onNavigate,
  collapsed = false,
  onToggleCollapsed,
}: {
  onCreateTeam: () => void
  active: NavKey | undefined
  onNavigate?: () => void
  collapsed?: boolean
  onToggleCollapsed?: () => void
}) {
  const unread = (useQuery(notificationsQuery).data ?? []).filter((item) => !item.read).length
  const showsPulls = (useQuery(shownRepositoriesQuery).data?.length ?? 0) > 0 || active === 'pull-requests'
  const toggleLabel = collapsed ? 'Expand sidebar' : 'Collapse sidebar'

  return (
    <div className={styles.sidebar} data-collapsed={collapsed || undefined}>
      <div className={styles.top}>
        <WorkspaceSwitcher />
        {onToggleCollapsed && (
          <Tooltip content={toggleLabel} side={collapsed ? 'right' : 'bottom'}>
            <button
              type="button"
              className={styles.collapse}
              aria-label={toggleLabel}
              aria-expanded={!collapsed}
              onClick={onToggleCollapsed}
            >
              <Icon icon={collapsed ? PanelLeftOpenIcon : PanelLeftCloseIcon} size={16} />
            </button>
          </Tooltip>
        )}
      </div>

      <nav className={styles.scroll} aria-label="Workspace">
        <ul className={styles.list}>
          {NAV.filter((item) => item.key !== 'pull-requests' || showsPulls).map((item) => {
            const current = item.key === active
            return (
              <li key={item.key}>
                <RailTip show={collapsed} label={item.label}>
                  <Link
                    to={item.to}
                    className={styles.item}
                    data-active={current || undefined}
                    aria-current={current ? 'page' : undefined}
                    aria-label={collapsed ? item.label : undefined}
                    onClick={onNavigate}
                  >
                    <Icon icon={item.icon} size={16} className={styles.itemIcon} />
                    <span className={styles.itemLabel}>{item.label}</span>
                    {item.key === 'inbox' && unread > 0 && (
                      <span className={styles.count} aria-label={`${unread} unread`} data-unread="">
                        {unread}
                      </span>
                    )}
                  </Link>
                </RailTip>
              </li>
            )
          })}
        </ul>

        <Teams onCreateTeam={onCreateTeam} onNavigate={onNavigate} collapsed={collapsed} />
      </nav>

      <div className={styles.bottom}>
        <AccountMenu />
      </div>
    </div>
  )
}
