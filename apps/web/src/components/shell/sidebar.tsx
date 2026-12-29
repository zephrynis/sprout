import {
  ArrowDown01Icon,
  Folder01Icon,
  GitPullRequestIcon,
  InboxIcon,
  Logout03Icon,
  PanelLeftCloseIcon,
  PanelLeftOpenIcon,
  Search01Icon,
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
import { Link, useNavigate, useParams } from '@tanstack/react-router'
import { useMemo, useRef, type ReactElement, type ReactNode } from 'react'
import { byStatusAndName, isProjectOpen } from '@/components/projects/project-meta'
import { TeamIcon } from '@/components/teams/team-icon'
import { Avatar } from '@/components/ui/avatar/avatar'
import menuStyles from '@/components/ui/dropdown-menu/dropdown-menu.module.css'
import { Icon } from '@/components/ui/lib/icons'
import { Tooltip } from '@/components/ui/tooltip/tooltip'
import { useFolded } from '@/hooks/use-folded'
import { api, type Project, type Team } from '@/lib/api/client'
import { sessionQuery, workspacesQuery } from '@/lib/api/queries'
import { commands } from '@/components/commands/commands'
import { KeyHint, Keys } from '@/components/ui/keys'
import { mayLeave } from '@/lib/may-leave'
import { pressToOpen } from '@/lib/press-to-open'
import { useSession } from '@/lib/session'
import type { ShortcutId } from '@/lib/shortcuts'
import { createStore, useStore } from '@/lib/store'
import { useJoinTeam, useMembers, useNotifications, useProjects, useRepositories, useSyncStatus, useTeams } from '@/lib/sync'
import { sync } from '@/lib/sync/browser'
import styles from './sidebar.module.css'

export type NavKey = 'inbox' | 'issues' | 'projects' | 'pull-requests'

const NAV = [
  { key: 'inbox', label: 'Inbox', to: '/inbox', icon: InboxIcon, shortcut: 'goInbox' },
  { key: 'issues', label: 'Issues', to: '/issues', icon: Task01Icon, shortcut: 'goIssues' },
  { key: 'projects', label: 'Projects', to: '/projects', icon: Folder01Icon, shortcut: 'goProjects' },
  // Only once a repository is shown.
  { key: 'pull-requests', label: 'Pull requests', to: '/pull-requests', icon: GitPullRequestIcon, shortcut: 'goPulls' },
] as const

/** In the icon-only rail every row names itself in a tooltip; at full width it only teaches the keys, if it has any. */
function RailTip({ show, label, shortcut, children }: { show: boolean; label: string; shortcut?: ShortcutId; children: ReactElement }) {
  if (!show && !shortcut) return children
  return (
    <Tooltip content={shortcut ? <KeyHint id={shortcut}>{label}</KeyHint> : label} side="right">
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

  async function open(workspaceId: string) {
    if (await mayLeave()) switchWorkspace.mutate(workspaceId)
  }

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
            onSelect={() => !current && void open(workspace.id)}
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
  const avatarUrl = useMembers()?.find(({ id }) => id === session?.user.id)?.avatarUrl ?? undefined
  const queryClient = useQueryClient()
  const navigate = useNavigate()
  if (!session) return null

  async function logOut() {
    if (!(await mayLeave())) return
    void sync.leave()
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

const projectsOf = (team: Team, projects: Project[]) => projects.filter((project) => project.teams.some(({ id }) => id === team.id))

/** A project is in the list once for each of its teams. Only the one under the team it was opened from is marked. */
const openedFrom = createStore<string | undefined>(undefined)

/** Stands for the whole list of teams among the IDs of the teams that are folded. */
const ALL_TEAMS = 'teams'

/** The teams you are in, each above its open projects. */
function Teams({
  onCreateTeam,
  onNavigate,
  collapsed,
  projects,
  folded,
  onToggle,
  marked,
}: {
  onCreateTeam: () => void
  onNavigate?: () => void
  collapsed: boolean
  projects: Project[]
  folded: string[]
  onToggle: (id: string) => void
  /** The project on the screen, and the team to show that under. */
  marked?: { teamId: string; projectId?: string }
}) {
  const teams = useTeams()
  const { state, retry } = useSyncStatus()
  const open = !folded.includes(ALL_TEAMS)
  const joined = (teams ?? []).filter((team) => team.joined)
  const openingDialog = useRef(false)
  const join = useJoinTeam()

  return (
    <section className={styles.section}>
      <button type="button" className={styles.sectionHead} aria-expanded={open} onClick={() => onToggle(ALL_TEAMS)}>
        Teams
        <Icon icon={ArrowDown01Icon} size={14} className={styles.chevron} />
      </button>
      <div className={styles.folding} inert={!open && !collapsed}>
        <ul className={styles.list} aria-label={collapsed ? 'Teams' : undefined}>
          {!teams && state !== 'failed'
            ? Array.from({ length: 2 }, (_, index) => (
                <li key={index} className={styles.itemPlaceholder} aria-hidden="true">
                  <span />
                  <span style={{ width: `${48 + index * 18}%` }} />
                </li>
              ))
            : joined.map((team) => {
                const own = collapsed ? [] : projectsOf(team, projects)
                const isFolded = folded.includes(team.id)
                return (
                  <li key={team.id}>
                    <div className={styles.team}>
                      <RailTip show={collapsed} label={team.name}>
                        <Link
                          to="/teams/$teamKey"
                          params={{ teamKey: team.key }}
                          className={styles.item}
                          activeProps={{ 'data-active': true }}
                          aria-label={collapsed ? team.name : undefined}
                          {...pressToOpen(onNavigate)}
                        >
                          <TeamIcon team={team} />
                          <span className={styles.itemLabel}>{team.name}</span>
                        </Link>
                      </RailTip>
                      {own.length > 0 && (
                        <button
                          type="button"
                          className={styles.fold}
                          aria-label={`Projects of ${team.name}`}
                          aria-expanded={!isFolded}
                          onClick={() => onToggle(team.id)}
                        >
                          <Icon icon={ArrowDown01Icon} size={14} className={styles.chevron} />
                        </button>
                      )}
                    </div>
                    {own.length > 0 && (
                      <div className={styles.folding} inert={isFolded}>
                        <ul className={`${styles.list} ${styles.projects}`} aria-label={`Projects of ${team.name}`}>
                          {own.map((project) => (
                            <li key={project.id}>
                              <Link
                                to="/projects/$projectId"
                                params={{ projectId: project.id }}
                                className={styles.item}
                                data-active={(marked?.teamId === team.id && marked.projectId === project.id) || undefined}
                                title={project.name}
                                {...pressToOpen(() => {
                                  openedFrom.set(team.id)
                                  onNavigate?.()
                                })}
                              >
                                <span className={styles.itemLabel}>{project.name}</span>
                              </Link>
                            </li>
                          ))}
                        </ul>
                      </div>
                    )}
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
              {!teams && state === 'failed' && <MenuItem onSelect={retry}>Retry loading teams</MenuItem>}
              {teams?.filter(team => !team.joined).map(team => (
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
 * `onNavigate` is called as something is opened from it, for the drawer to get out of the way.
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
  const unread = (useNotifications() ?? []).filter((item) => !item.read).length
  const showsPulls = (useRepositories()?.length ?? 0) > 0 || active === 'pull-requests'
  const { folded, toggle } = useFolded('sprout.sidebar.folded')
  const allProjects = useProjects()
  const teams = useTeams() ?? []
  const projects = useMemo(() => (allProjects ?? []).filter(isProjectOpen).sort(byStatusAndName), [allProjects])
  const { projectId } = useParams({ strict: false })
  const fromTeam = useStore(openedFrom, (value) => value)
  const placesOfProject =
    collapsed || folded.includes(ALL_TEAMS)
      ? []
      : teams.filter((team) => team.joined && !folded.includes(team.id) && projectsOf(team, projects).some(({ id }) => id === projectId))
  const markedTeam = placesOfProject.find(({ id }) => id === fromTeam) ?? placesOfProject[0]
  const toggleLabel = collapsed ? 'Expand sidebar' : 'Collapse sidebar'

  return (
    <div className={styles.sidebar} data-collapsed={collapsed || undefined}>
      <div className={styles.top}>
        <WorkspaceSwitcher />
        {onToggleCollapsed && (
          <Tooltip content={<KeyHint id="sidebar">{toggleLabel}</KeyHint>} side={collapsed ? 'right' : 'bottom'}>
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
          <li>
            <RailTip show={collapsed} label="Search" shortcut={collapsed ? 'commands' : undefined}>
              <button type="button" className={styles.item} aria-label="Search and run commands" onClick={() => {
                onNavigate?.()
                commands.set({ issues: [] })
              }}>
                <Icon icon={Search01Icon} size={16} className={styles.itemIcon} />
                <span className={styles.itemLabel}>Search</span>
                <span className={styles.itemKeys}><Keys id="commands" /></span>
              </button>
            </RailTip>
          </li>
          {NAV.filter((item) => item.key !== 'pull-requests' || showsPulls).map((item) => {
            const current = item.key === active && !(item.key === 'projects' && markedTeam)
            return (
              <li key={item.key}>
                <RailTip show={collapsed} label={item.label} shortcut={item.shortcut}>
                  <Link
                    to={item.to}
                    activeOptions={{ exact: true }}
                    className={styles.item}
                    data-active={current || undefined}
                    aria-current={current ? 'page' : undefined}
                    aria-label={collapsed ? item.label : undefined}
                    {...pressToOpen(onNavigate)}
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

        <Teams
          onCreateTeam={onCreateTeam}
          onNavigate={onNavigate}
          collapsed={collapsed}
          projects={projects}
          folded={folded}
          onToggle={toggle}
          marked={markedTeam && { teamId: markedTeam.id, projectId }}
        />
      </nav>

      <div className={styles.bottom}>
        <AccountMenu />
      </div>
    </div>
  )
}
